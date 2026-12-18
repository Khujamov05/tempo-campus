import { useMemo, useState } from 'react';
import { ArrowLeftRight, Check, Lightbulb, MapPin } from 'lucide-react';
import { useI18n } from './i18n';
import { LESSON_PERIODS, SHORT_DAYS, DAYS, parseData, type Data, type Lesson } from './model';
import { applyHint, suggestMoves, type SlotHint, type Reason } from './scheduler';

/** Подсказки переноса пары: свободные слоты, обмен местами и смена аудитории. */
export default function MoveHints({
  data,
  lesson,
  onApply,
}: {
  data: Data;
  lesson: Lesson;
  onApply: (next: Data, message: string) => void;
}) {
  const { t } = useI18n();
  const hints = useMemo(() => suggestMoves(data, lesson.id), [data, lesson.id]);
  const [picked, pick] = useState<SlotHint | null>(null);
  const [error, setError] = useState('');
  const reason = (r: Reason) => t(r.key, r.values);
  const label = (s: SlotHint) =>
    `${t(DAYS[s.day])}, ${t('Пара {number}', { number: s.period + 1 })} (${LESSON_PERIODS[s.period].start})`;
  function apply(hint: SlotHint, room?: string) {
    try {
      const next = applyHint(data, lesson.id, hint, room);
      parseData(JSON.stringify(next));
      onApply(next, hint.status === 'swap' ? 'Пары поменялись местами' : 'Занятие перенесено');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Ошибка в расписании');
    }
  }
  const free = hints.slots.filter((s) => s.status === 'best' || s.status === 'ok').length;
  const swaps = hints.slots.filter((s) => s.status === 'swap').length;
  return (
    <details className="move-hints" open>
      <summary>
        <Lightbulb size={16} aria-hidden="true" />
        {t('Подсказки переноса')}
        <span className="move-hints-count">
          {t('{free} свободных · {swaps} обменов', { free, swaps })}
        </span>
      </summary>
      <p className="move-hints-legend">
        <span className="hint-key best" /> {t('лучше всего')}
        <span className="hint-key ok" /> {t('свободно')}
        <span className="hint-key swap" /> {t('обмен')}
        <span className="hint-key blocked" /> {t('занято')}
      </p>
      <div className="hint-grid" role="grid" aria-label={t('Подсказки переноса')}>
        <span />
        {SHORT_DAYS.map((d) => (
          <span key={d} className="hint-day">
            {t(d)}
          </span>
        ))}
        {LESSON_PERIODS.map((period, p) => (
          <div className="hint-row" role="row" key={period.start}>
            <span className="hint-period">{p + 1}</span>
            {SHORT_DAYS.map((_, d) => {
              const s = hints.slots.find((x) => x.day === d && x.period === p)!;
              const title =
                s.status === 'current'
                  ? t('Сейчас здесь')
                  : s.status === 'blocked'
                    ? s.reasons.map(reason).join('\n')
                    : `${label(s)} · ${t('Аудитория')} ${s.room}${s.reasons.length ? '\n' + s.reasons.map(reason).join('\n') : ''}`;
              return (
                <button
                  type="button"
                  key={d}
                  role="gridcell"
                  className={`hint-cell ${s.status} ${picked === s ? 'picked' : ''}`}
                  title={title}
                  aria-label={`${label(s)}: ${title}`}
                  disabled={s.status === 'blocked' || s.status === 'current'}
                  onClick={() => {
                    pick(s);
                    setError('');
                  }}
                >
                  {s.status === 'current' ? (
                    <Check size={13} />
                  ) : s.status === 'swap' ? (
                    <ArrowLeftRight size={12} />
                  ) : s.status === 'blocked' ? (
                    ''
                  ) : (
                    s.room
                  )}
                </button>
              );
            })}
          </div>
        ))}
      </div>
      {picked && (
        <div className="hint-detail">
          <div>
            <strong>{label(picked)}</strong>
            <span>
              {t('Аудитория')} {picked.room}
              {picked.reasons.length ? ` · ${picked.reasons.map(reason).join('; ')}` : ''}
            </span>
          </div>
          <button type="button" className="button primary" onClick={() => apply(picked)}>
            {t(picked.status === 'swap' ? 'Поменять местами' : 'Перенести сюда')}
          </button>
        </div>
      )}
      {hints.rooms.length > 0 && (
        <div className="hint-rooms">
          <span>
            <MapPin size={14} aria-hidden="true" />{' '}
            {t('Свободные подходящие аудитории в это же время')}
          </span>
          {hints.rooms.map((r) => (
            <button
              type="button"
              key={r.name}
              className="hint-room"
              title={`${t('Вместимость')} ${r.seats} · ${t('Компьютеры')} ${r.computers}${r.screen ? ' · ' + t('Экран') : ''}`}
              onClick={() =>
                apply(
                  {
                    day: lesson.day,
                    period: LESSON_PERIODS.findIndex((p) => p.start === lesson.start),
                    status: 'ok',
                    reasons: [],
                  },
                  r.name,
                )
              }
            >
              {r.name}
              <small>
                {r.seats}
                {r.computers ? ` · ${t('{count} ПК', { count: r.computers })}` : ''}
              </small>
            </button>
          ))}
        </div>
      )}
      {error && (
        <p className="form-error" role="alert">
          {t(error)}
        </p>
      )}
    </details>
  );
}
