import { expect, test, type Browser, type Page } from '@playwright/test';

// Helpers ---------------------------------------------------------------------

async function join(browser: Browser, name: string, size = { width: 1280, height: 800 }, firstTime = false) {
  const context = await browser.newContext({ viewport: size });
  // most tests are about people who already know their way around
  if (!firstTime) await context.addInitScript(() => localStorage.setItem('mirro.tour.seen', '1'));
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const page = await context.newPage();
  await page.goto('/login');
  await page.getByPlaceholder('Asha').fill(name);
  await page.getByRole('button', { name: 'Start a board' }).click();
  await page.waitForURL('/');
  return page;
}

const boardId = (page: Page) => page.url().split('/b/')[1];

/** Owner creates a share link and the guest opens it. */
async function share(owner: Page, guest: Page, role: 'editor' | 'commenter' | 'viewer' = 'editor') {
  const token = await owner.evaluate(async ([id, r]) => {
    const res = await fetch(`/api/boards/${id}/share-links`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${localStorage.getItem('mirro.token')}` },
      body: JSON.stringify({ role: r }),
    });
    return (await res.json()).token as string;
  }, [boardId(owner), role] as const);
  await guest.goto(`/join/${token}`);
  await guest.waitForURL(/\/b\//);
  await expect(guest.locator('.status')).toHaveText(/Live/);
}

/** Board objects as the server sees them. */
async function objects(page: Page) {
  return page.evaluate(async (id) => {
    const res = await fetch(`/api/boards/${id}/objects`, { headers: { authorization: `Bearer ${localStorage.getItem('mirro.token')}` } });
    return (await res.json()).objects as { id: string; type: string; text: string; x: number; y: number }[];
  }, boardId(page));
}

/** Where an object is on this person's screen. Everyone has their own camera, so fixed coordinates won't do. */
async function onScreen(page: Page, match: (o: { type: string; text: string }) => boolean) {
  await page.waitForTimeout(500); // the camera is saved shortly after it stops moving
  const o = (await objects(page)).find(match)! as unknown as { x: number; y: number; w: number; h: number };
  const cam = await page.evaluate((id) => JSON.parse(localStorage.getItem(`mirro.cam.${id}`)!), boardId(page));
  const box = (await page.locator('.canvas-host canvas').boundingBox())!;
  return [box.x + (o.x + o.w / 2 - cam.x) * cam.zoom, box.y + (o.y + o.h / 2 - cam.y) * cam.zoom] as const;
}

async function newBoard(page: Page, template = 'Blank') {
  await page.getByRole('button', { name: new RegExp(`^${template}`) }).click();
  await page.waitForURL(/\/b\//);
  await expect(page.locator('.status')).toHaveText(/Live/);
}

// Tests -----------------------------------------------------------------------

test('two people see each other\'s notes and cursors live', async ({ browser }) => {
  const a = await join(browser, 'Asha');
  const b = await join(browser, 'Ravi');
  await newBoard(a);
  await share(a, b);

  await a.mouse.dblclick(500, 350);
  await a.keyboard.type('Ship the beta');
  await a.keyboard.press('Escape');

  await expect.poll(async () => (await objects(b)).map((o) => o.text)).toContain('Ship the beta');
  // Ravi's avatar shows up for Asha
  await expect(a.locator('.presence .avatar')).toHaveCount(2);
});

test('AI clustering lands for everyone and the requester can undo it', async ({ browser }) => {
  const a = await join(browser, 'Asha');
  const b = await join(browser, 'Ravi');
  await newBoard(a);
  await share(a, b);

  for (const [i, text] of ['Deploys are slow', 'Slow deploy pipeline', 'Team lunch was great', 'Lunch was fun'].entries()) {
    await a.mouse.dblclick(300 + i * 220, 350);
    await a.keyboard.type(text);
    await a.keyboard.press('Escape');
  }
  await a.mouse.click(1000, 700);
  await a.keyboard.press('Control+a');
  await a.locator('.ai-chip').click();

  const frames = async (p: Page) => (await objects(p)).filter((o) => o.type === 'frame').length;
  await expect.poll(() => frames(b), { timeout: 45_000 }).toBeGreaterThan(0);

  // the AI panel is open now and covers the right side, so click the canvas on the left
  await a.mouse.click(150, 700);
  await a.keyboard.press('Control+z');
  await expect.poll(() => frames(b)).toBe(0);
});

test('dot votes stay hidden until revealed', async ({ browser }) => {
  const a = await join(browser, 'Asha');
  const b = await join(browser, 'Ravi');
  await newBoard(a, 'Retro');
  await share(a, b);

  await a.getByRole('button', { name: 'Start dot voting' }).click();
  await expect(b.locator('.session-bar')).toContainText('3 of 3 dots left');
  for (const p of [a, b]) await p.mouse.click(...(await onScreen(p, (o) => o.type === 'sticky')));
  await expect(b.locator('.session-bar')).toContainText('2 of 3 dots left');

  await a.getByRole('button', { name: 'Reveal results' }).click();
  await expect(b.locator('.session-bar')).toContainText('Results shown');
});

test('presenting pulls the other person\'s view along', async ({ browser }) => {
  const a = await join(browser, 'Asha');
  const b = await join(browser, 'Ravi', { width: 1000, height: 700 });
  await newBoard(a, 'User journey');
  await share(a, b);

  await a.getByRole('button', { name: 'Present' }).click();
  await expect(b.locator('.follow-label')).toContainText('Asha is presenting');
  await b.getByRole('button', { name: 'Look around on my own' }).click();
  await expect(b.locator('.follow-label')).toHaveCount(0);
});

test('pasting Mermaid makes editable shapes, one undo removes them', async ({ browser }) => {
  const a = await join(browser, 'Asha');
  await newBoard(a);
  await a.evaluate(() => navigator.clipboard.writeText('flowchart LR\n  web[Web] --> api[API] --> db[(Postgres)]'));
  await a.mouse.click(640, 400);
  await a.keyboard.press('Control+v');
  await expect.poll(async () => (await objects(a)).length).toBe(6); // frame + 3 shapes + 2 connectors
  await a.mouse.click(1100, 700);
  await a.keyboard.press('Control+z');
  await expect.poll(async () => (await objects(a)).length).toBe(0);
});

test('a viewer sees the board but gets no editing tools', async ({ browser }) => {
  const a = await join(browser, 'Asha');
  const v = await join(browser, 'Guest');
  await newBoard(a, 'Retro');
  await share(a, v, 'viewer');

  await expect(v.locator('.role')).toHaveText('viewer');
  await expect(v.locator('.toolbar button')).toHaveCount(2); // select and pan only
  await v.mouse.dblclick(800, 600); // would create a sticky for an editor
  const before = (await objects(a)).length;
  await v.waitForTimeout(500);
  expect((await objects(a)).length).toBe(before);
});

test('a test browser can open a board straight from an eval-session token', async ({ browser }) => {
  const page = await (await browser.newContext()).newPage();
  await page.goto('/login');
  const s = await page.evaluate(async () => (await fetch('/api/eval/session', { method: 'POST' })).json());
  await page.evaluate(async ([id, token]) => {
    await fetch(`/api/boards/${id}/objects`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify({ type: 'sticky', x: 100, y: 100, w: 180, h: 140, text: 'made by the API' }),
    });
  }, [s.board_id, s.editor_token]);

  await page.goto(`/b/${s.board_id}?token=${s.editor_token}`);
  await expect(page.locator('.status')).toHaveText(/Live/);
  await expect(page.locator('.role')).toHaveText('editor');
  expect(page.url()).not.toContain('token='); // removed from the address bar
});

test('two people typing in the same sticky both keep their words, and see each other live', async ({ browser }) => {
  const a = await join(browser, 'Asha');
  const b = await join(browser, 'Ravi');
  await newBoard(a);
  await share(a, b);

  await a.mouse.dblclick(500, 350);
  await a.keyboard.type('Launch');
  await a.keyboard.press('Escape');
  await expect.poll(async () => (await objects(b)).map((o) => o.text)).toContain('Launch');

  // both open the same sticky and type at the end at the same time
  await a.mouse.dblclick(500, 350);
  await b.mouse.dblclick(500, 350);
  await a.keyboard.press('End');
  await b.keyboard.press('End');
  await Promise.all([a.keyboard.type(' plan', { delay: 40 }), b.keyboard.type(' party', { delay: 40 })]);

  // each editor shows the other person's words without closing it
  await expect.poll(() => a.locator('textarea.text-editor').inputValue()).toMatch(/party/);
  await expect.poll(() => b.locator('textarea.text-editor').inputValue()).toMatch(/plan/);
  await a.keyboard.press('Escape');
  await b.keyboard.press('Escape');
  const text = (await objects(a)).find((o) => o.type === 'sticky')!.text;
  // both words kept, each in one piece (no "paplanrty")
  expect(text).toMatch(/^Launch( plan party| party plan)$/);
});

test('the sticky and text tools open an editor you can type in', async ({ browser }) => {
  const a = await join(browser, 'Asha');
  await newBoard(a);

  await a.getByRole('button', { name: 'Sticky note' }).click();
  await a.mouse.click(400, 350);
  await a.keyboard.type('From the sticky tool');
  await a.keyboard.press('Escape');

  await a.getByRole('button', { name: 'Text', exact: true }).click();
  await a.mouse.click(700, 350);
  await a.keyboard.type('From the text tool');
  await a.keyboard.press('Escape');

  await expect.poll(async () => (await objects(a)).map((o) => `${o.type}: ${o.text}`).sort())
    .toEqual(['sticky: From the sticky tool', 'text: From the text tool']);

  // a text box left empty is removed when you click away
  await a.getByRole('button', { name: 'Text', exact: true }).click();
  await a.mouse.click(700, 500);
  await expect(a.locator('textarea.text-editor')).toBeFocused();
  await a.mouse.click(900, 600);
  await expect.poll(async () => (await objects(a)).length).toBe(2);

  // clicking the board still takes focus away from the title, and saves it
  const title = a.getByLabel('Board title');
  await title.fill('Launch retro');
  await a.mouse.click(600, 600);
  await expect(title).not.toBeFocused();
});

test('a board can be reopened and edited with no connection, and merges when it returns', async ({ browser }) => {
  const a = await join(browser, 'Asha');
  const b = await join(browser, 'Ravi');
  await newBoard(a);
  await share(a, b);
  await a.mouse.dblclick(400, 350);
  await a.keyboard.type('Before the train');
  await a.keyboard.press('Escape');
  await a.reload(); // the service worker is in charge from the second load
  await expect(a.locator('.status')).toHaveText(/Live/);
  await a.waitForTimeout(500);

  await a.context().setOffline(true);
  await a.reload();
  await expect(a.locator('.toolbar')).toBeVisible();
  await a.mouse.dblclick(750, 350);
  await a.keyboard.type('Written in the tunnel');
  await a.keyboard.press('Escape');
  await b.mouse.dblclick(500, 600);
  await b.keyboard.type('Meanwhile, online');
  await b.keyboard.press('Escape');

  await a.context().setOffline(false);
  await expect.poll(async () => (await objects(b)).map((o) => o.text).sort(), { timeout: 20_000 })
    .toEqual(['Before the train', 'Meanwhile, online', 'Written in the tunnel']);
});

test('a workspace invite link lets a teammate into its boards', async ({ browser }) => {
  const a = await join(browser, 'Asha');
  const b = await join(browser, 'Ravi');
  a.on('dialog', (d) => void d.accept('Launch team'));
  await a.getByRole('button', { name: '+ New workspace' }).click();
  await expect(a.getByRole('heading', { name: 'Start something in Launch team' })).toBeVisible();
  await a.getByRole('button', { name: 'Invite people' }).click();
  const link = await a.locator('.ws-people code').innerText();
  await newBoard(a, 'Retro');

  await b.goto(new URL(link).pathname);
  await expect(b.getByRole('link', { name: /Retro/ })).toBeVisible();
  await b.getByRole('link', { name: /Retro/ }).click();
  await expect(b.locator('.status')).toHaveText(/Live/);
  await expect(a.locator('.presence .avatar')).toHaveCount(2);
});

test('two fingers pan and zoom without drawing anything', async ({ browser }) => {
  const a = await join(browser, 'Asha');
  await newBoard(a);
  const zoom = () => a.locator('.zoom-controls button').nth(1).innerText();
  expect(await zoom()).toBe('100%');
  await a.getByRole('button', { name: 'Rectangle' }).click();

  const cdp = await a.context().newCDPSession(a);
  const touch = (type: string, points: [number, number][]) =>
    cdp.send('Input.dispatchTouchEvent', { type: type as 'touchStart', touchPoints: points.map(([x, y], id) => ({ x, y, id })) });
  await touch('touchStart', [[500, 400]]); // starts a rectangle...
  await touch('touchStart', [[500, 400], [600, 400]]); // ...then turns out to be a pinch
  for (let i = 1; i <= 5; i++) await touch('touchMove', [[500 - i * 10, 400], [600 + i * 10, 400]]);
  await touch('touchEnd', []);

  await expect.poll(zoom).toBe('200%');
  expect(await objects(a)).toEqual([]);
});

test('removing someone from the board locks their open tab right away', async ({ browser }) => {
  const a = await join(browser, 'Asha');
  const b = await join(browser, 'Ravi');
  await newBoard(a);
  await share(a, b);
  await a.getByRole('button', { name: 'Share' }).click();
  await a.getByRole('button', { name: 'Remove Ravi' }).click();
  await expect(b.locator('.status')).toHaveText(/no longer have access/);
  await expect(b.getByRole('button', { name: 'Sticky note' })).toHaveCount(0);
});

test('a finished AI diagram moves into view for the person who asked', async ({ browser }) => {
  const a = await join(browser, 'Asha', { width: 1000, height: 700 });
  await newBoard(a);
  await a.getByTitle('AI facilitator').click();
  await a.getByPlaceholder('Describe a system or flow…').fill('A -> B -> C -> D -> E -> F -> G');
  await a.getByRole('button', { name: 'Draw it' }).click();
  await expect(a.locator('.toast')).toContainText('Drew', { timeout: 45_000 });
  const host = (await a.locator('.canvas-host').boundingBox())!;
  for (const o of (await objects(a)).filter((x) => x.type !== 'connector' && x.type !== 'frame')) {
    const [x] = await onScreen(a, (c) => c.text === o.text);
    expect(x).toBeGreaterThan(host.x);
    expect(x).toBeLessThan(host.x + host.width);
  }
});

test('a new person gets the film, a practice board and a tour of every button', async ({ browser }) => {
  const a = await join(browser, 'Asha', undefined, true);
  // a feature tile plays its part of the film
  await a.getByRole('button', { name: /Ask the AI/ }).click();
  await expect.poll(() => a.locator('video').evaluate((v: HTMLVideoElement) => v.currentTime), { timeout: 20_000 }).toBeGreaterThan(58);

  await a.getByRole('button', { name: 'Show me around' }).click();
  await expect(a.locator('.status')).toHaveText(/Live/);
  const card = a.getByRole('dialog', { name: 'Guided tour' });
  const seen: string[] = [];
  for (let i = 0; i < 20 && (await card.isVisible()); i++) {
    seen.push(await card.getByRole('heading').innerText());
    const box = (await card.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.y).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(1280);
    expect(box.y + box.height).toBeLessThanOrEqual(800);
    await card.locator('.primary').click();
    await a.waitForTimeout(400);
  }
  expect(seen).toHaveLength(12);
  expect(new Set(seen).size).toBe(12);

  // it doesn't start again on the next board, but it's one click away
  await a.goto('/');
  await newBoard(a);
  await a.waitForTimeout(500);
  await expect(card).toHaveCount(0);
  await a.keyboard.press('?');
  await a.getByRole('button', { name: 'Take the tour' }).click();
  await expect(card).toBeVisible();
  // the dimmed board still takes clicks, so people can try things during the tour
  await a.mouse.dblclick(640, 420);
  await a.keyboard.type('Trying it out');
  await a.keyboard.press('Escape');
  await expect.poll(async () => (await objects(a)).map((o) => o.text)).toContain('Trying it out');
});

test('someone invited to a board is offered the tour, not put through it', async ({ browser }) => {
  const a = await join(browser, 'Asha');
  const b = await join(browser, 'Ravi', undefined, true);
  await newBoard(a);
  await share(a, b, 'viewer');
  await expect(b.getByRole('dialog', { name: 'Guided tour' })).toHaveCount(0);
  await b.getByRole('button', { name: 'Show me around' }).click();
  await expect(b.getByRole('dialog', { name: 'Guided tour' })).toContainText('Your tools');
});

test('six browsers adding notes at once while the API writes too: nothing is lost', async ({ browser }) => {
  test.setTimeout(120_000);
  const setup = await (await browser.newContext()).newPage();
  await setup.goto('/login');
  const s = await setup.evaluate(async () => (await fetch('/api/eval/session', { method: 'POST' })).json());

  // six people, as the brief's test does: owner and editor tokens, each in its own browser context
  const people: Page[] = [];
  for (let i = 0; i < 6; i++) {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    await context.addInitScript(() => localStorage.setItem('mirro.tour.seen', '1'));
    const page = await context.newPage();
    await page.goto(`/b/${s.board_id}?token=${i % 2 ? s.owner_token : s.editor_token}`);
    await expect(page.locator('.status')).toHaveText(/Live/);
    people.push(page);
  }

  // everyone adds five notes in their own row at the same time, while the API adds 30 more
  const api = setup.evaluate(async ([id, token]) => {
    await Promise.all(Array.from({ length: 30 }, (_, k) => fetch(`/api/boards/${id}/objects`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify({ type: 'rect', x: 2000 + k * 40, y: 2000, w: 30, h: 30, text: `api ${k}` }),
    })));
  }, [s.board_id, s.editor_token] as const);
  await Promise.all([api, ...people.map(async (page, i) => {
    for (let j = 0; j < 5; j++) {
      await page.mouse.dblclick(250 + j * 200, 120 + i * 130);
      await page.keyboard.type(`p${i} n${j}`);
      await page.keyboard.press('Escape');
    }
  })]);

  const expected = [...Array.from({ length: 6 }, (_, i) => Array.from({ length: 5 }, (_, j) => `p${i} n${j}`)).flat(),
    ...Array.from({ length: 30 }, (_, k) => `api ${k}`)].sort();
  await expect.poll(async () => (await objects(people[0])).map((o) => o.text).sort(), { timeout: 15_000 }).toEqual(expected);
  // every browser is still connected after the burst
  for (const page of people) await expect(page.locator('.status')).toHaveText(/Live/);
});
