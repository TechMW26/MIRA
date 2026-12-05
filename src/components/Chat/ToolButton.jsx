import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

export default function ToolButton({ label, placement = 'top', ...props }) {
  return <button type="button" {...props} aria-label={label} data-tool-tip={placement} />;
}

const opposite = { top: 'bottom', bottom: 'top', left: 'right', right: 'left' };

export function ToolTooltipLayer({ scopeRef }) {
  const [anchor, setAnchor] = useState(null);
  const tipRef = useRef(null);

  useEffect(() => {
    const scope = scopeRef.current;
    let focusedTool = null;
    const toolAt = node => {
      const tool = node?.closest?.('button[data-tool-tip]');
      return tool && scope.contains(tool) ? tool : null;
    };
    const pointAt = (from, to, event) => {
      if (event.pointerType !== 'touch' && from !== to) setAnchor(to || focusedTool);
    };
    const pointerOver = event => pointAt(toolAt(event.relatedTarget), toolAt(event.target), event);
    const pointerOut = event => pointAt(toolAt(event.target), toolAt(event.relatedTarget), event);
    const focusIn = event => {
      const tool = toolAt(event.target);
      focusedTool = tool?.matches(':focus-visible') ? tool : null;
      setAnchor(focusedTool);
    };
    const dismiss = () => { focusedTool = null; setAnchor(null); };
    const keyDown = event => { if (event.key === 'Escape') dismiss(); };
    scope.addEventListener('pointerover', pointerOver);
    scope.addEventListener('pointerout', pointerOut);
    scope.addEventListener('focusin', focusIn);
    scope.addEventListener('focusout', dismiss);
    scope.addEventListener('click', dismiss, true);
    document.addEventListener('keydown', keyDown);
    window.addEventListener('blur', dismiss);
    return () => {
      scope.removeEventListener('pointerover', pointerOver);
      scope.removeEventListener('pointerout', pointerOut);
      scope.removeEventListener('focusin', focusIn);
      scope.removeEventListener('focusout', dismiss);
      scope.removeEventListener('click', dismiss, true);
      document.removeEventListener('keydown', keyDown);
      window.removeEventListener('blur', dismiss);
    };
  }, [scopeRef]);

  useLayoutEffect(() => {
    if (!anchor) return;
    const tip = tipRef.current;
    const viewport = window.visualViewport;
    const place = () => {
      if (!anchor.isConnected) { setAnchor(null); return; }
      const rect = anchor.getBoundingClientRect();
      const left = (viewport?.offsetLeft ?? 0) + 8;
      const top = (viewport?.offsetTop ?? 0) + 8;
      const right = left + (viewport?.width ?? document.documentElement.clientWidth) - 16;
      const bottom = top + (viewport?.height ?? document.documentElement.clientHeight) - 16;
      tip.style.maxWidth = `${Math.max(1, right - left)}px`;
      const { width, height } = tip.getBoundingClientRect();
      const x = rect.left + (rect.width - width) / 2;
      const y = rect.top + (rect.height - height) / 2;
      const positions = {
        top: [x, rect.top - height - 6], bottom: [x, rect.bottom + 6],
        left: [rect.left - width - 6, y], right: [rect.right + 6, y],
      };
      const preferred = anchor.dataset.toolTip;
      const fits = side => {
        const [px, py] = positions[side];
        return side === 'left' || side === 'right' ? px >= left && px + width <= right : py >= top && py + height <= bottom;
      };
      const side = [preferred, opposite[preferred], 'top', 'bottom'].find(fits) || preferred;
      const [px, py] = positions[side];
      tip.style.left = `${Math.max(left, Math.min(px, right - width))}px`;
      tip.style.top = `${Math.max(top, Math.min(py, bottom - height))}px`;
    };
    place();
    const resize = new ResizeObserver(place);
    for (const node of [anchor, tip, scopeRef.current, anchor.closest('.hud-composer-dock, .welcome-orbit-layer')]) {
      if (node) resize.observe(node);
    }
    const visibility = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) setAnchor(current => current === anchor ? null : current);
    });
    visibility.observe(anchor);
    document.addEventListener('scroll', place, true);
    viewport?.addEventListener('resize', place);
    viewport?.addEventListener('scroll', place);
    return () => {
      resize.disconnect();
      visibility.disconnect();
      document.removeEventListener('scroll', place, true);
      viewport?.removeEventListener('resize', place);
      viewport?.removeEventListener('scroll', place);
    };
  }, [anchor, scopeRef]);

  return anchor && createPortal(
    <span role="tooltip" className="hud-tool-tip" ref={tipRef}>{anchor.getAttribute('aria-label')}</span>,
    document.body,
  );
}
