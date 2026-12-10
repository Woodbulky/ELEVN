'use client';

import { useEffect, useRef, useState } from 'react';

/**
 * Applies the surrounding GET filter form as soon as a field changes.
 * Without JavaScript the form's own submit button still works; once this
 * component mounts, the button is hidden and a short status line announces
 * that results update automatically.
 */
export function AutoSubmitFilters() {
  const markerRef = useRef<HTMLSpanElement>(null);
  const [active, setActive] = useState(false);

  useEffect(() => {
    const form = markerRef.current?.closest('form');
    if (!form) return;
    form.setAttribute('data-auto-submit', 'true');
    setActive(true);
    let timer: ReturnType<typeof setTimeout> | null = null;
    const onChange = (event: Event) => {
      const target = event.target as HTMLElement | null;
      if (!target || !('name' in target)) return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        if (form.checkValidity()) form.requestSubmit();
      }, 150);
    };
    form.addEventListener('change', onChange);
    return () => {
      if (timer) clearTimeout(timer);
      form.removeEventListener('change', onChange);
      form.removeAttribute('data-auto-submit');
    };
  }, []);

  return (
    <span ref={markerRef} className="report-auto-note" aria-live="polite">
      {active ? 'Results update when you change a filter.' : null}
    </span>
  );
}
