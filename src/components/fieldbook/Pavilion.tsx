'use client';

import { useEffect, useRef } from 'react';
import { drawGround } from './drawGround';

export function Pavilion() {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    drawGround(canvas);
    const observer = new ResizeObserver(() => drawGround(canvas));
    observer.observe(canvas);
    return () => observer.disconnect();
  }, []);
  return <div className="pavilion" aria-hidden="true"><canvas ref={ref} /></div>;
}
