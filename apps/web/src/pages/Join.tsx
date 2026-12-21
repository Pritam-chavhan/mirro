import { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { api } from '../lib/api';

export function JoinPage() {
  const { token } = useParams();
  const navigate = useNavigate();
  const [error, setError] = useState('');

  useEffect(() => {
    api<{ boardId: string }>('POST', `/share/${token}/join`)
      .then((r) => navigate(`/b/${r.boardId}`, { replace: true }))
      .catch((e) => setError(e.message));
  }, [token, navigate]);

  return <div className="center-page">{error ? <p className="error">{error}</p> : <p className="muted">Opening the board…</p>}</div>;
}
