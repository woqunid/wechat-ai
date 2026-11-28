import { X } from 'lucide-react';
import { useEffect, useRef } from 'react';

export function Modal({ as: Tag = 'section', onClose, closeLabel = '关闭', className = '', backdropClassName = '', children, ref, ...props }) {
  const dialog = useRef(null);
  const close = useRef(onClose); close.current = onClose;
  useEffect(() => {
    const previous = document.activeElement;
    const controls = () => [...dialog.current.querySelectorAll('button:not(:disabled),input:not(:disabled):not([hidden]),textarea:not(:disabled),select:not(:disabled),summary,[tabindex="0"]')].filter(node => node.getClientRects().length);
    controls()[0]?.focus({ preventScroll: true });
    const keydown = event => {
      if ([...document.querySelectorAll('[role="dialog"]')].at(-1) !== dialog.current) return;
      if (event.key === 'Escape' && close.current) { event.preventDefault(); event.stopImmediatePropagation(); close.current(); }
      if (event.key !== 'Tab') return;
      const items = controls();
      const first = items[0], last = items.at(-1);
      if (!first) return;
      if (!dialog.current.contains(document.activeElement) || event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    };
    document.addEventListener('keydown', keydown, true);
    return () => { document.removeEventListener('keydown', keydown, true); if (previous?.isConnected) previous.focus({ preventScroll: true }); };
  }, []);
  return <div className={`modal-backdrop ${backdropClassName}`.trim()} onClick={onClose}>
    <Tag ref={node => { dialog.current = node; if (typeof ref === 'function') ref(node); else if (ref) ref.current = node; }} className={`small-modal ${className}`.trim()} role="dialog" aria-modal="true" onClick={event => event.stopPropagation()} {...props}>
      {onClose && <button className="modal-close" type="button" aria-label={closeLabel} onClick={onClose}><X size={18}/></button>}
      {children}
    </Tag>
  </div>;
}

export function ConfirmDialog({ eyebrow, eyebrowClassName = '', title, children, onClose, cancelLabel = '取消', confirmLabel, confirmClassName = 'publish-action', confirmDisabled, onConfirm }) {
  return <Modal onClose={onClose}>
    {eyebrow && <span className={`eyebrow ${eyebrowClassName}`.trim()}>{eyebrow}</span>}
    <h2>{title}</h2>
    {children}
    <div className="modal-buttons">
      <button className="ghost-action" onClick={onClose}>{cancelLabel}</button>
      {onConfirm && <button className={confirmClassName} disabled={confirmDisabled} onClick={onConfirm}>{confirmLabel}</button>}
    </div>
  </Modal>;
}
