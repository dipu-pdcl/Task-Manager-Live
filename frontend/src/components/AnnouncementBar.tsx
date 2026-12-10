import React, { useEffect, useRef, useState, useCallback } from 'react';
import { Megaphone, AlertTriangle } from 'lucide-react';
import { api } from '../lib/api';
import { cx } from '../lib/utils';

export interface AnnouncementItem {
  id: number;
  message: string;
  is_urgent: number | boolean;
  is_active: number | boolean;
  sort_order: number;
  created_at?: string;
}

const SCROLL_SPEED_PX_PER_SEC = 65;

export default function AnnouncementBar() {
  const [items, setItems] = useState<AnnouncementItem[]>([]);
  const mounted = useRef(true);
  const trackRef = useRef<HTMLDivElement>(null);
  const animationRef = useRef<number>(0);
  const positionRef = useRef(0);
  const lastTimeRef = useRef(0);
  const contentWidthRef = useRef(0);
  const viewportWidthRef = useRef(0);

  const load = async () => {
    try {
      const res = await api.get<{ announcements: AnnouncementItem[] }>('/announcements/active');
      if (mounted.current) setItems(res?.announcements || []);
    } catch {
      /* silent */
    }
  };

  useEffect(() => {
    mounted.current = true;
    load();
    const onUpdate = (e: Event) => {
      const d = (e as CustomEvent).detail;
      if (d?.announcements) setItems(d.announcements);
      else load();
    };
    window.addEventListener('announcements:updated', onUpdate);
    return () => {
      mounted.current = false;
      window.removeEventListener('announcements:updated', onUpdate);
    };
  }, []);

  const animate = useCallback((timestamp: number) => {
    if (!trackRef.current || !mounted.current) return;

    const track = trackRef.current;
    if (!lastTimeRef.current) lastTimeRef.current = timestamp;

    const delta = (timestamp - lastTimeRef.current) / 1000;
    lastTimeRef.current = timestamp;

    positionRef.current -= SCROLL_SPEED_PX_PER_SEC * delta;

    const seq = track.querySelector('.announcement-seq');
    if (seq) {
      const seqWidth = (seq as HTMLElement).offsetWidth;
      if (Math.abs(positionRef.current) >= seqWidth) {
        positionRef.current += seqWidth;
      }
    }

    track.style.transform = `translateX(${positionRef.current}px)`;
    animationRef.current = requestAnimationFrame(animate);
  }, []);

  useEffect(() => {
    if (!items.length) return;
    if (!trackRef.current) return;

    lastTimeRef.current = 0;
    positionRef.current = 0;
    if (animationRef.current) cancelAnimationFrame(animationRef.current);
    animationRef.current = requestAnimationFrame(animate);

    return () => {
      if (animationRef.current) cancelAnimationFrame(animationRef.current);
    };
  }, [items, animate]);

  const handleMouseEnter = () => {
    if (animationRef.current) {
      cancelAnimationFrame(animationRef.current);
      animationRef.current = 0;
    }
  };

  const handleMouseLeave = () => {
    lastTimeRef.current = 0;
    if (!animationRef.current) {
      animationRef.current = requestAnimationFrame(animate);
    }
  };

  if (!items.length) return null;

  const hasUrgent = items.some((a) => !!a.is_urgent);

  return (
    <div
      className={cx(
        'relative z-20 shrink-0 overflow-hidden border-b',
        hasUrgent
          ? 'bg-red-600 text-white border-red-700'
          : 'bg-brand text-white border-brand'
      )}
      role="status"
      aria-live="polite"
      aria-label="Announcements"
      onMouseEnter={handleMouseEnter}
      onMouseLeave={handleMouseLeave}
    >
      <div className="pointer-events-none absolute inset-y-0 left-0 w-8 bg-gradient-to-r from-inherit to-transparent z-10" />
      <div className="pointer-events-none absolute inset-y-0 right-0 w-8 bg-gradient-to-l from-inherit to-transparent z-10" />

      <div className="flex items-center gap-2 sm:gap-3">
        <div className={cx('flex items-center gap-1.5 px-2 sm:px-3 py-1.5 shrink-0 text-[11px] sm:text-xs font-bold uppercase tracking-wide', hasUrgent ? 'bg-red-700/60' : 'bg-black/15')}>
          {hasUrgent ? <AlertTriangle size={14} /> : <Megaphone size={14} />}
          <span className="hidden xs:inline sm:inline">{hasUrgent ? 'Urgent' : 'Notice'}</span>
        </div>
        <div className="flex-1 overflow-hidden py-1.5">
          <div ref={trackRef} className="announcement-track" style={{ willChange: 'transform' }}>
            {[0, 1].map((dup) => (
              <div key={dup} className="announcement-seq" aria-hidden={dup === 1}>
                {items.map((a, i) => (
                  <span
                    key={`${dup}-${a.id}`}
                    className={cx(
                      'inline-flex items-center gap-1.5 px-3 sm:px-4 text-xs sm:text-sm whitespace-nowrap',
                      !!a.is_urgent && 'font-semibold'
                    )}
                  >
                    {i > 0 && <span className="text-white/50 text-base leading-none" aria-hidden>·</span>}
                    {a.is_urgent ? (
                      <span className="inline-block w-1.5 h-1.5 rounded-full bg-yellow-300 shrink-0" />
                    ) : (
                      <span className="inline-block w-1.5 h-1.5 rounded-full bg-brand shrink-0" />
                    )}
                    {a.message}
                  </span>
                ))}
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}