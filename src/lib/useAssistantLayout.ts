import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from 'react';

const WIDTH_KEY = 'zhiyu-assistant-width-v1';
const DEFAULT_WIDTH = 380;
const MIN_WIDTH = 320;
const MAX_WIDTH = 720;

export function useAssistantLayout(open: boolean, sidebarWidth: number) {
  const [viewport, setViewport] = useState(window.innerWidth);
  const [preferredWidth, setPreferredWidth] = useState(() => {
    try {
      const saved = Number(localStorage.getItem(WIDTH_KEY));
      if (Number.isFinite(saved) && saved >= MIN_WIDTH && saved <= MAX_WIDTH) return saved;
    } catch { /* Keep resizing available without browser storage. */ }
    return DEFAULT_WIDTH;
  });
  const [resizing, setResizing] = useState(false);
  const drag = useRef<{ pointerId: number; startX: number; startWidth: number } | null>(null);
  const isMobile = viewport <= 570;
  const maximumWidth = Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, viewport > 1100 ? viewport - sidebarWidth - 360 : viewport - 24));
  const width = isMobile ? Math.min(400, viewport) : Math.min(preferredWidth, maximumWidth);

  useEffect(() => {
    const resize = () => setViewport(window.innerWidth);
    window.addEventListener('resize', resize);
    return () => window.removeEventListener('resize', resize);
  }, []);
  useEffect(() => {
    try { localStorage.setItem(WIDTH_KEY, String(preferredWidth)); } catch { /* Remember for this session. */ }
  }, [preferredWidth]);
  useEffect(() => {
    if (!open || isMobile) { drag.current = null; setResizing(false); }
  }, [open, isMobile]);
  useEffect(() => {
    document.body.classList.toggle('resizing-assistant', resizing);
    return () => document.body.classList.remove('resizing-assistant');
  }, [resizing]);

  const setWidth = (value: number) => setPreferredWidth(Math.min(maximumWidth, Math.max(MIN_WIDTH, Math.round(value))));
  const endResize = (event: PointerEvent<HTMLDivElement>) => {
    if (drag.current?.pointerId !== event.pointerId) return;
    drag.current = null;
    setResizing(false);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
  };

  return {
    width, minimumWidth: MIN_WIDTH, maximumWidth, isMobile, resizing,
    style: { '--assistant-width': `${width}px` } as CSSProperties,
    resizeProps: {
      onPointerDown: (event: PointerEvent<HTMLDivElement>) => {
        if (!open || isMobile || event.button !== 0) return;
        event.preventDefault();
        event.currentTarget.focus();
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = { pointerId: event.pointerId, startX: event.clientX, startWidth: width };
        setResizing(true);
      },
      onPointerMove: (event: PointerEvent<HTMLDivElement>) => {
        if (drag.current?.pointerId === event.pointerId) setWidth(drag.current.startWidth + drag.current.startX - event.clientX);
      },
      onPointerUp: endResize,
      onPointerCancel: endResize,
      onLostPointerCapture: () => { drag.current = null; setResizing(false); },
      onDoubleClick: () => setWidth(DEFAULT_WIDTH),
      onKeyDown: (event: KeyboardEvent<HTMLDivElement>) => {
        if (!open || isMobile || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
        event.preventDefault();
        const step = event.shiftKey ? 40 : 16;
        setWidth(event.key === 'Home' ? MIN_WIDTH : event.key === 'End' ? maximumWidth : width + (event.key === 'ArrowLeft' ? step : -step));
      },
    },
  };
}

export type AssistantLayout = ReturnType<typeof useAssistantLayout>;
