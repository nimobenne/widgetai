'use client';

import { useEffect } from 'react';

export default function WidgetDemo({ site, label }: { site: string; label: string }) {
  useEffect(() => {
    const host = document.getElementById('widgetai-demo');
    if (!host || host.querySelector('script')) return;
    const script = document.createElement('script');
    script.src = '/widget.js';
    script.dataset.site = site;
    script.dataset.mode = 'inline';
    script.dataset.target = '#widgetai-demo';
    script.dataset.theme = 'auto';
    script.dataset.accent = 'var(--accent)';
    host.append(script);
  }, [site]);
  return <div id="widgetai-demo" className="demo-mount" aria-label={label} />;
}
