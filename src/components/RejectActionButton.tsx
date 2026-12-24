import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { REJECT_REASONS } from '../types';

interface RejectActionButtonProps {
  label?: string;
  className?: string;
  disabled?: boolean;
  align?: 'left' | 'right' | 'center';
  large?: boolean;
  onReject: (reasons: string[]) => Promise<void> | void;
}

export const RejectActionButton: React.FC<RejectActionButtonProps> = ({
  label = '不合格',
  className = 'btn btn-sm btn-danger-text',
  disabled = false,
  align = 'right',
  large = false,
  onReject,
}) => {
  const anchorRef = useRef<HTMLDivElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const closeTimerRef = useRef<number | null>(null);

  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ top: number; left: number; placement: 'bottom' | 'top' }>({
    top: 0,
    left: 0,
    placement: 'bottom',
  });

  const clearCloseTimer = useCallback(() => {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  }, []);

  const updatePosition = useCallback(() => {
    const el = anchorRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const menuWidth = large ? 290 : 264;
    const estimatedHeight = 380;
    const spaceBelow = window.innerHeight - rect.bottom;
    const spaceAbove = rect.top;
    const placement: 'bottom' | 'top' =
      spaceBelow < estimatedHeight && spaceAbove > spaceBelow ? 'top' : 'bottom';

    let left = rect.left;
    if (align === 'right') {
      left = rect.right - menuWidth;
    } else if (align === 'center') {
      left = rect.left + rect.width / 2 - menuWidth / 2;
    }
    left = Math.max(12, Math.min(window.innerWidth - menuWidth - 12, left));

    const top = placement === 'bottom' ? rect.bottom + 8 : rect.top - 8;
    setPos({ top, left, placement });
  }, [align, large]);

  const openMenu = useCallback(() => {
    if (disabled) return;
    clearCloseTimer();
    updatePosition();
    setOpen(true);
  }, [clearCloseTimer, disabled, updatePosition]);

  const scheduleClose = useCallback(() => {
    clearCloseTimer();
    closeTimerRef.current = window.setTimeout(() => {
      setOpen(false);
    }, 200);
  }, [clearCloseTimer]);

  useEffect(() => {
    return () => clearCloseTimer();
  }, [clearCloseTimer]);

  // Reposition or close on scroll/resize/outside tap
  useEffect(() => {
    if (!open) return;
    const onScrollOrResize = () => updatePosition();
    const onOutsidePointer = (e: MouseEvent) => {
      const target = e.target as Node;
      if (anchorRef.current?.contains(target) || popoverRef.current?.contains(target)) {
        return;
      }
      setOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('scroll', onScrollOrResize, true);
    window.addEventListener('resize', onScrollOrResize);
    window.addEventListener('mousedown', onOutsidePointer);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('scroll', onScrollOrResize, true);
      window.removeEventListener('resize', onScrollOrResize);
      window.removeEventListener('mousedown', onOutsidePointer);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open, updatePosition]);

  const handleDirectReject = () => {
    if (disabled) return;
    clearCloseTimer();
    setOpen(false);
    void onReject([]);
  };

  const handlePickReason = (reason: string) => {
    if (disabled) return;
    clearCloseTimer();
    setOpen(false);
    void onReject([reason]);
  };

  return (
    <div
      ref={anchorRef}
      className={`reject-action-wrap${large ? ' is-large' : ''}`}
      onPointerEnter={(e) => {
        if (e.pointerType === 'mouse') openMenu();
      }}
      onPointerLeave={(e) => {
        if (e.pointerType === 'mouse') scheduleClose();
      }}
    >
      <button
        type="button"
        className={className}
        disabled={disabled}
        onClick={handleDirectReject}
      >
        {label}
      </button>

      {/* Touch-device helper button so mobile/tablet users without hover can also pick a reason */}
      <button
        type="button"
        className={`reject-reason-trigger${large ? ' is-large' : ''}`}
        disabled={disabled}
        aria-label="选择不合格理由"
        aria-expanded={open}
        onClick={(e) => {
          e.stopPropagation();
          if (open) {
            setOpen(false);
          } else {
            openMenu();
          }
        }}
      >
        选理由 ▾
      </button>

      {open &&
        createPortal(
          <div
            ref={popoverRef}
            className={`reject-popover${pos.placement === 'top' ? ' place-top' : ''}${
              large ? ' is-large' : ''
            }`}
            style={{ top: pos.top, left: pos.left }}
            role="menu"
            aria-label="选择不合格理由"
            onMouseEnter={clearCloseTimer}
            onMouseLeave={scheduleClose}
          >
            <div className="reject-popover-head">
              选理由直接判定不合格（不选可直接点按钮）
            </div>
            <div className="reject-popover-list">
              {REJECT_REASONS.map((reason) => (
                <button
                  key={reason}
                  type="button"
                  role="menuitem"
                  className="reject-popover-item"
                  onClick={() => handlePickReason(reason)}
                >
                  {reason}
                </button>
              ))}
            </div>
          </div>,
          document.body
        )}
    </div>
  );
};
