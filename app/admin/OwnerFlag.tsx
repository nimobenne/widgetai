'use client';

import { useEffect } from 'react';

// Same flag as ?widgetai-test=1: keeps the owner's own questions out of the log and stats.
export default function OwnerFlag() {
  useEffect(() => { try { localStorage.setItem('widgetai-test', '1'); } catch { /* storage can be off */ } }, []);
  return null;
}
