import { useLayoutEffect, useRef, type ReactNode } from 'react';

interface OverlayDialogProps {
  titleId: string;
  onClose: () => void;
  drawer?: boolean;
  children: ReactNode;
}

export function OverlayDialog({ titleId, onClose, drawer = false, children }: OverlayDialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);

  return (
    <dialog ref={ref} aria-labelledby={titleId} className={drawer ? 'launcher-dialog drawer' : 'launcher-dialog'}
      onCancel={(event) => { event.preventDefault(); onClose(); }}
      onClick={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      {children}
    </dialog>
  );
}
