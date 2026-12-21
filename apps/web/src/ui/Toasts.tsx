import { useEffect, useState } from 'react';

type Toast = { id: number; text: string; action?: { label: string; run: () => void } };
let push: (t: Omit<Toast, 'id'>) => void = () => {};
let seq = 0;

export function toast(text: string, action?: Toast['action']) {
  push({ text, action });
}

export function Toasts() {
  const [items, setItems] = useState<Toast[]>([]);
  useEffect(() => {
    push = (t) => {
      const id = ++seq;
      setItems((xs) => [...xs.slice(-2), { ...t, id }]);
      setTimeout(() => setItems((xs) => xs.filter((x) => x.id !== id)), t.action ? 8000 : 4000);
    };
    return () => { push = () => {}; };
  }, []);
  return (
    <div className="toasts" role="status">
      {items.map((t) => (
        <div key={t.id} className="toast">
          {t.text}
          {t.action && <button onClick={() => { t.action!.run(); setItems((xs) => xs.filter((x) => x.id !== t.id)); }}>{t.action.label}</button>}
        </div>
      ))}
    </div>
  );
}
