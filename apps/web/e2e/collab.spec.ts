import { expect, test, type Browser, type Page } from '@playwright/test';

// Helpers ---------------------------------------------------------------------

async function join(browser: Browser, name: string, size = { width: 1280, height: 800 }) {
  const context = await browser.newContext({ viewport: size });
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
  await a.mouse.click(320, 330);
  await b.mouse.click(320, 330);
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
