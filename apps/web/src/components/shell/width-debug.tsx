'use client';

import { useSearchParams } from 'next/navigation';
import { useEffect, useState } from 'react';

/**
 * A page that is wider than the screen is hard to describe from a photo, and the app inside a phone's WebView cannot be opened in
 * a desktop browser. Open any page with `?debugwidth=1` and this box lists the screen width, the page width and the widest things
 * on the page, so one screenshot says what is pushing the page sideways. It does nothing without that address.
 */
function Report() {
  const [lines, setLines] = useState<string[]>(['measuring...']);

  useEffect(() => {
    const measure = () => {
      const screen = window.innerWidth;
      const out: string[] = [
        `screen ${screen}px  page ${document.documentElement.scrollWidth}px  body ${Math.round(document.body.getBoundingClientRect().width)}px`,
        `zoom ${window.visualViewport?.scale ?? '?'}  ratio ${window.devicePixelRatio}  text ${getComputedStyle(document.documentElement).fontSize}`,
        navigator.userAgent.replace(/^Mozilla\/5\.0 /, '').slice(0, 90),
      ];
      const wide = [...document.querySelectorAll<HTMLElement>('body *')]
        .filter(
          (el) => !el.closest('[data-width-debug]') && getComputedStyle(el).position !== 'fixed',
        )
        .map((el) => ({ el, box: el.getBoundingClientRect() }))
        .filter((x) => x.box.width > 0 && x.box.right > screen + 1)
        .sort((a, b) => b.box.right - a.box.right)
        .slice(0, 6);
      out.push(wide.length === 0 ? 'nothing is wider than the screen' : 'wider than the screen:');
      for (const { el, box } of wide)
        out.push(
          `${el.tagName.toLowerCase()}.${String(el.className).replace(/\s+/g, ' ').slice(0, 48)} right ${Math.round(box.right)} width ${Math.round(box.width)}`,
        );
      setLines(out);
    };
    const first = setTimeout(measure, 400);
    const every = setInterval(measure, 1500);
    return () => {
      clearTimeout(first);
      clearInterval(every);
    };
  }, []);

  return (
    <pre
      data-width-debug
      className="fixed inset-x-0 bottom-0 z-[90] max-h-[45dvh] overflow-auto whitespace-pre-wrap break-all bg-black/85 p-2 text-[10px] leading-tight text-white"
    >
      {lines.join('\n')}
    </pre>
  );
}

export function WidthDebug() {
  const on = useSearchParams().get('debugwidth') === '1';
  return on ? <Report /> : null;
}
