import { useMemo, useState, type FormEvent } from 'react';
import { AlertTriangle, Pencil, Plus, Sparkles, Trash2, Wand2 } from 'lucide-react';
import { Modal } from './App';
import { useI18n } from './i18n';
import {
  DAYS,
  SHORT_DAYS,
  TYPES,
  LESSON_PERIODS,
  parseData,
  settingsOf,
  uid,
  type Data,
  type LessonType,
  type PlanItem,
  type PlanSettings,
} from './model';
import {
  generateSchedule,
  groupLoads,
  planDemand,
  teacherLoads,
  type GenerateResult,
  type Issue,
} from './scheduler';
import type { Profile } from './access';

const SHORT_TYPE: Record<LessonType, string> = {
  Лекция: 'Л',
  Практика: 'П',
  Семинар: 'С',
  Лабораторная: 'Лаб',
};
const pairs = (every: number, half: number) => `${every || (half ? '' : '0')}${half ? '½' : ''}`;

function PlanForm({
  data,
  item,
  onSave,
  onClose,
}: {
  data: Data;
  item?: PlanItem;
  onSave: (item: PlanItem) => void;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const settings = settingsOf(data);
  const [draft, setDraft] = useState<PlanItem>(
    item ?? {
      id: uid(),
      subjectId: data.subjects[0].id,
      groupIds: [data.groups[0].id],
      credits: 4,
      weeks: 15,
      hours: { Лекция: 30, Практика: 30 },
      needs: { Лекция: { screen: true } },
    },
  );
  const [error, setError] = useState('');
  const demand = planDemand(draft, settings);
  function submit(event: FormEvent) {
    event.preventDefault();
    if (!draft.groupIds.length) return setError('Выберите хотя бы одну группу');
    const hours = Object.fromEntries(
      Object.entries(draft.hours).filter(([, h]) => h && h > 0),
    ) as PlanItem['hours'];
    onSave({ ...draft, hours });
  }
  const setNeed = (type: LessonType, key: 'computers' | 'screen', value: boolean) =>
    setDraft((d) => ({
      ...d,
      needs: { ...d.needs, [type]: { ...d.needs?.[type], [key]: value || undefined } },
    }));
  return (
    <Modal
      title={t(item ? 'Строка учебного плана' : 'Новая строка учебного плана')}
      subtitle={t('1 кредит = {hours} ч, 1 пара = 2 академических часа', {
        hours: settings.hoursPerCredit,
      })}
      onClose={onClose}
    >
      <form className="form plan-form" onSubmit={submit}>
        <label>
          {t('Предмет')}
          <select
            value={draft.subjectId}
            onChange={(e) => setDraft({ ...draft, subjectId: e.target.value })}
          >
            {data.subjects.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        </label>
        <fieldset>
          <legend>{t('Поток: группы слушают лекции вместе')}</legend>
          <div className="check-grid">
            {data.groups.map((g) => (
              <label key={g.id}>
                <input
                  type="checkbox"
                  checked={draft.groupIds.includes(g.id)}
                  onChange={(e) =>
                    setDraft({
                      ...draft,
                      groupIds: e.target.checked
                        ? [...draft.groupIds, g.id]
                        : draft.groupIds.filter((id) => id !== g.id),
                    })
                  }
                />
                {g.name}
              </label>
            ))}
          </div>
        </fieldset>
        <div className="form-row three">
          {(
            [
              ['credits', 'Кредиты', 1, 60],
              ['weeks', 'Недель занятий', 1, 30],
              ['semester', 'Семестр', 1, 16],
            ] as const
          ).map(([key, label, min, max]) => (
            <label key={key}>
              {t(label)}
              <input
                type="number"
                min={min}
                max={max}
                required={key !== 'semester'}
                value={draft[key] ?? ''}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    [key]: e.target.value === '' ? undefined : Number(e.target.value),
                  })
                }
              />
            </label>
          ))}
        </div>
        <table className="plan-hours">
          <thead>
            <tr>
              <th>{t('Формат')}</th>
              <th>{t('Часов за семестр')}</th>
              <th>{t('Пар в неделю')}</th>
              <th>{t('Ведёт')}</th>
              <th>{t('Аудитория')}</th>
            </tr>
          </thead>
          <tbody>
            {TYPES.map((type) => {
              const d = demand.demands.find((x) => x.type === type);
              return (
                <tr key={type}>
                  <th scope="row">{t(type)}</th>
                  <td>
                    <input
                      type="number"
                      min={0}
                      step={2}
                      aria-label={`${t(type)}: ${t('Часов за семестр')}`}
                      value={draft.hours[type] ?? ''}
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          hours: { ...draft.hours, [type]: Number(e.target.value) || undefined },
                        })
                      }
                    />
                  </td>
                  <td className="plan-pairs">
                    {d ? (
                      <>
                        <strong>{pairs(d.every, d.half)}</strong>
                        {d.half > 0 && <small>{t('½ — через неделю')}</small>}
                      </>
                    ) : (
                      '—'
                    )}
                  </td>
                  <td>
                    <select
                      aria-label={`${t(type)}: ${t('Ведёт')}`}
                      value={draft.teachers?.[type] ?? ''}
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          teachers: { ...draft.teachers, [type]: e.target.value || undefined },
                        })
                      }
                    >
                      <option value="">{t('Как в предмете')}</option>
                      {data.teachers.map((x) => (
                        <option key={x.id} value={x.id}>
                          {x.short ?? x.name}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td className="plan-needs">
                    <label>
                      <input
                        type="checkbox"
                        checked={!!draft.needs?.[type]?.computers}
                        onChange={(e) => setNeed(type, 'computers', e.target.checked)}
                      />
                      {t('Компьютеры')}
                    </label>
                    <label>
                      <input
                        type="checkbox"
                        checked={!!draft.needs?.[type]?.screen}
                        onChange={(e) => setNeed(type, 'screen', e.target.checked)}
                      />
                      {t('Экран')}
                    </label>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        <label className="lock-toggle">
          <input
            type="checkbox"
            checked={!!draft.morning}
            onChange={(e) => setDraft({ ...draft, morning: e.target.checked || undefined })}
          />
          {t('Трудный предмет: ставить на первые пары')}
        </label>
        <p className="plan-summary">
          {t('Всего {total} ч: аудиторных {auditory} ч, самостоятельная работа {self} ч', {
            total: demand.total,
            auditory: demand.auditory,
            self: demand.selfStudy,
          })}
        </p>
        <IssueList issues={demand.issues} />
        {error && (
          <p className="form-error" role="alert">
            {t(error)}
          </p>
        )}
        <div className="modal-actions">
          <button type="button" className="button secondary" onClick={onClose}>
            {t('Отмена')}
          </button>
          <button className="button primary">{t('Сохранить')}</button>
        </div>
      </form>
    </Modal>
  );
}

function IssueList({ issues }: { issues: Issue[] }) {
  const { t } = useI18n();
  if (!issues.length) return null;
  return (
    <ul className="issue-list">
      {issues.map((i, n) => (
        <li key={n} className={i.level}>
          <AlertTriangle size={14} aria-hidden="true" />
          {i.values?.subject ? `${i.values.subject}: ` : ''}
          {t(i.key, i.values ? { ...i.values, type: t(String(i.values.type ?? '')) } : undefined)}
        </li>
      ))}
    </ul>
  );
}

export default function Planner({
  data,
  editable,
  save,
  profile,
  onGenerated,
}: {
  data: Data;
  editable: boolean;
  save: (next: Data) => void;
  profile?: Profile;
  onGenerated: (message: string) => void;
}) {
  const { t } = useI18n();
  const settings = settingsOf(data);
  const plan = data.plan ?? [];
  const [editing, setEditing] = useState<PlanItem | 'new' | null>(null);
  const [error, setError] = useState('');
  const [teacherId, setTeacherId] = useState(data.teachers[0]?.id ?? '');
  const directions = [...new Set(data.groups.map((g) => g.description))];
  const [scope, setScope] = useState(`dir:${directions[0] ?? ''}`);
  const [replaceManual, setReplaceManual] = useState(false);
  const [result, setResult] = useState<GenerateResult | null>(null);
  const loads = useMemo(() => groupLoads(data), [data]);
  const teacherRows = useMemo(() => teacherLoads(data), [data]);
  const myTeacher = profile?.role === 'teacher' ? profile.teacher_id : null;
  const subjectName = (id: string) => data.subjects.find((s) => s.id === id)?.name ?? '—';
  const groupName = (id: string) => data.groups.find((g) => g.id === id)?.name ?? '—';

  function commit(next: Data) {
    try {
      parseData(JSON.stringify(next));
      save(next);
      setError('');
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Ошибка в расписании');
      return false;
    }
  }
  const setSettings = (patch: Partial<PlanSettings>) =>
    commit({ ...data, settings: { ...settings, ...patch } });
  const scopeGroups = () =>
    scope === 'all'
      ? data.groups.map((g) => g.id)
      : scope.startsWith('dir:')
        ? data.groups.filter((g) => g.description === scope.slice(4)).map((g) => g.id)
        : [scope.slice(6)];
  function generate() {
    try {
      setResult(generateSchedule(data, { groupIds: scopeGroups(), replaceManual }));
      setError('');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Ошибка в расписании');
    }
  }
  const teacher = data.teachers.find((x) => x.id === teacherId);
  const visiblePlan = myTeacher
    ? plan.filter((item) =>
        TYPES.some(
          (type) =>
            item.hours[type] &&
            (item.teachers?.[type] ??
              (type === 'Лекция'
                ? data.subjects.find((s) => s.id === item.subjectId)?.teacherId
                : (data.subjects.find((s) => s.id === item.subjectId)?.additionalTeacherIds?.[0] ??
                  data.subjects.find((s) => s.id === item.subjectId)?.teacherId))) === myTeacher,
        ),
      )
    : plan;

  return (
    <section className="workflow-page planner">
      <div className="workflow-heading">
        <div>
          <span className="eyebrow">{t('КРЕДИТЫ · ЧАСЫ · ПАРЫ')}</span>
          <h1>{t(myTeacher ? 'Моя нагрузка' : 'Учебный план и генерация')}</h1>
          <p>
            {t(
              myTeacher
                ? 'Ваши предметы по учебному плану и пары, уже поставленные в расписание.'
                : 'Заполните учебный план, размеры групп и доступность преподавателей — генератор составит расписание всего направления.',
            )}
          </p>
        </div>
      </div>
      {error && (
        <p className="warning" role="alert">
          {t(error)}
        </p>
      )}

      {editable && (
        <section className="workflow-card">
          <div className="workflow-card-title">
            <h2>{t('Нормы')}</h2>
          </div>
          <div className="settings-row">
            {(
              [
                ['hoursPerCredit', 'Часов в 1 кредите', 10, 60],
                ['maxPairsPerWeek', 'Максимум пар в неделю', 1, 36],
                ['maxPairsPerDay', 'Максимум пар в день', 1, 6],
              ] as const
            ).map(([key, label, min, max]) => (
              <label key={key}>
                {t(label)}
                <input
                  type="number"
                  min={min}
                  max={max}
                  value={settings[key]}
                  onChange={(e) => setSettings({ [key]: Number(e.target.value) })}
                />
              </label>
            ))}
            <label className="inline-check">
              <input
                type="checkbox"
                checked={settings.saturday}
                onChange={(e) => setSettings({ saturday: e.target.checked })}
              />
              {t('Суббота — учебный день')}
            </label>
          </div>
        </section>
      )}

      {!myTeacher && (
        <section className="workflow-card">
          <div className="workflow-card-title">
            <h2>{t('Группы и недельная нагрузка')}</h2>
          </div>
          <div className="table-scroll">
            <table className="plan-table">
              <thead>
                <tr>
                  <th>{t('Группа')}</th>
                  <th>{t('Направление')}</th>
                  <th>{t('Курс')}</th>
                  <th>{t('Студентов')}</th>
                  <th>{t('Пар в неделю')}</th>
                </tr>
              </thead>
              <tbody>
                {data.groups.map((g) => {
                  const load = loads.find((l) => l.groupId === g.id)!;
                  return (
                    <tr key={g.id}>
                      <th scope="row">{g.name}</th>
                      <td>{g.description}</td>
                      {(['course', 'size'] as const).map((key) => (
                        <td key={key}>
                          {editable ? (
                            <input
                              type="number"
                              min={1}
                              max={key === 'course' ? 8 : 1000}
                              aria-label={`${g.name}: ${t(key === 'course' ? 'Курс' : 'Студентов')}`}
                              value={g[key] ?? ''}
                              onChange={(e) =>
                                commit({
                                  ...data,
                                  groups: data.groups.map((x) =>
                                    x.id === g.id
                                      ? { ...x, [key]: Number(e.target.value) || undefined }
                                      : x,
                                  ),
                                })
                              }
                            />
                          ) : (
                            (g[key] ?? '—')
                          )}
                        </td>
                      ))}
                      <td>
                        <span className={`load-badge ${load.week > load.limit ? 'over' : ''}`}>
                          {load.odd === load.even
                            ? load.week
                            : t('{odd} / {even} (нечёт./чёт.)', {
                                odd: load.odd,
                                even: load.even,
                              })}{' '}
                          / {load.limit}
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      )}

      <section className="workflow-card">
        <div className="workflow-card-title">
          <h2>{t(myTeacher ? 'Мои предметы по плану' : 'Учебный план')}</h2>
          {editable && (
            <button className="button primary" onClick={() => setEditing('new')}>
              <Plus size={16} />
              {t('Добавить строку')}
            </button>
          )}
        </div>
        {visiblePlan.length === 0 ? (
          <p className="muted">
            {t(
              editable
                ? 'Учебный план пуст. Добавьте предметы с кредитами и часами — по ним строится расписание.'
                : 'Для вас пока нет строк учебного плана.',
            )}
          </p>
        ) : (
          <div className="table-scroll">
            <table className="plan-table">
              <thead>
                <tr>
                  <th>{t('Предмет')}</th>
                  <th>{t('Поток')}</th>
                  <th>{t('Кредиты')}</th>
                  <th>{t('Аудиторных ч')}</th>
                  <th>{t('Пар в неделю')}</th>
                  <th>{t('Поставлено')}</th>
                  {editable && <th />}
                </tr>
              </thead>
              <tbody>
                {visiblePlan.map((item) => {
                  const d = planDemand(item, settings);
                  const placed = data.lessons.filter((l) => l.planId === item.id);
                  const need = d.demands.reduce(
                    (n, x) =>
                      n + (x.every + x.half) * (x.type === 'Лекция' ? 1 : item.groupIds.length),
                    0,
                  );
                  return (
                    <tr key={item.id}>
                      <th scope="row">
                        {subjectName(item.subjectId)}
                        {item.morning && <Sparkles size={12} aria-label={t('утренние пары')} />}
                        <IssueList issues={d.issues} />
                      </th>
                      <td>{item.groupIds.map(groupName).join(', ')}</td>
                      <td>
                        {item.credits}
                        <small>
                          {' '}
                          · {item.weeks} {t('нед.')}
                        </small>
                      </td>
                      <td>
                        {d.auditory}
                        <small> / {d.total}</small>
                      </td>
                      <td className="plan-pairs">
                        {d.demands.map((x) => (
                          <span key={x.type} title={t(x.type)}>
                            {t(SHORT_TYPE[x.type])} {pairs(x.every, x.half)}
                          </span>
                        ))}
                      </td>
                      <td>
                        <span className={`load-badge ${placed.length < need ? 'over' : 'done'}`}>
                          {placed.length} / {need}
                        </span>
                      </td>
                      {editable && (
                        <td className="row-actions">
                          <button
                            className="icon-button"
                            aria-label={t('Изменить')}
                            onClick={() => setEditing(item)}
                          >
                            <Pencil size={15} />
                          </button>
                          <button
                            className="icon-button"
                            aria-label={t('Удалить')}
                            onClick={() =>
                              window.confirm(
                                t(
                                  'Удалить строку учебного плана? Уже поставленные пары останутся в расписании.',
                                ),
                              ) &&
                              commit({
                                ...data,
                                plan: plan.filter((p) => p.id !== item.id),
                                lessons: data.lessons.map((l) =>
                                  l.planId === item.id ? { ...l, planId: undefined } : l,
                                ),
                              })
                            }
                          >
                            <Trash2 size={15} />
                          </button>
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {editable && (
        <section className="workflow-card">
          <div className="workflow-card-title">
            <h2>{t('Доступность преподавателей')}</h2>
          </div>
          <div className="settings-row">
            <label>
              {t('Преподаватель')}
              <select value={teacherId} onChange={(e) => setTeacherId(e.target.value)}>
                {data.teachers.map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              {t('Не больше пар в день')}
              <select
                value={teacher?.maxPerDay ?? ''}
                onChange={(e) =>
                  commit({
                    ...data,
                    teachers: data.teachers.map((x) =>
                      x.id === teacherId
                        ? { ...x, maxPerDay: Number(e.target.value) || undefined }
                        : x,
                    ),
                  })
                }
              >
                <option value="">{t('Без ограничения')}</option>
                {[1, 2, 3, 4, 5, 6].map((n) => (
                  <option key={n}>{n}</option>
                ))}
              </select>
            </label>
          </div>
          <p className="muted">{t('Отметьте пары, когда преподаватель не может вести занятия.')}</p>
          <div className="availability-grid">
            <span />
            {SHORT_DAYS.map((d) => (
              <span key={d} className="hint-day">
                {t(d)}
              </span>
            ))}
            {LESSON_PERIODS.map((period, p) => (
              <div className="hint-row" key={period.start}>
                <span className="hint-period">
                  {p + 1}
                  <small>{period.start}</small>
                </span>
                {DAYS.map((day, d) => {
                  const slot = `${d}:${p + 1}`;
                  const off = teacher?.unavailable?.includes(slot) ?? false;
                  return (
                    <button
                      key={day}
                      type="button"
                      className={`availability-cell ${off ? 'off' : ''}`}
                      aria-pressed={off}
                      aria-label={`${t(day)}, ${t('Пара {number}', { number: p + 1 })}`}
                      onClick={() => {
                        const current = teacher?.unavailable ?? [];
                        const unavailable = off
                          ? current.filter((x) => x !== slot)
                          : [...current, slot];
                        commit({
                          ...data,
                          teachers: data.teachers.map((x) =>
                            x.id === teacherId
                              ? { ...x, unavailable: unavailable.length ? unavailable : undefined }
                              : x,
                          ),
                        });
                      }}
                    >
                      {off ? '✕' : ''}
                    </button>
                  );
                })}
              </div>
            ))}
          </div>
        </section>
      )}

      {editable && (
        <section className="workflow-card generator-card">
          <div className="workflow-card-title">
            <h2>{t('Генерация расписания')}</h2>
          </div>
          <p className="muted">
            {t(
              'Порядок: сначала потоковые лекции, затем лабораторные в компьютерных классах, затем практика и семинары. Закреплённые пары и занятия других групп остаются на местах.',
            )}
          </p>
          <div className="settings-row">
            <label>
              {t('Для кого')}
              <select value={scope} onChange={(e) => setScope(e.target.value)}>
                {directions.map((d) => (
                  <option key={d} value={`dir:${d}`}>
                    {t('Направление: {name}', { name: d })}
                  </option>
                ))}
                <option value="all">{t('Все группы')}</option>
                {data.groups.map((g) => (
                  <option key={g.id} value={`group:${g.id}`}>
                    {t('Группа {name}', { name: g.name })}
                  </option>
                ))}
              </select>
            </label>
            <label className="inline-check">
              <input
                type="checkbox"
                checked={replaceManual}
                onChange={(e) => setReplaceManual(e.target.checked)}
              />
              {t('Заменить ручные занятия этих групп')}
            </label>
            <button className="button primary" onClick={generate} disabled={!plan.length}>
              <Wand2 size={16} />
              {t('Сгенерировать')}
            </button>
          </div>
          {result && (
            <div className="generator-result">
              <div className="workflow-stats">
                <div>
                  <strong>{result.created.length}</strong>
                  <span>{t('пар поставлено')}</span>
                </div>
                <div>
                  <strong>{result.unplaced.length}</strong>
                  <span>{t('не поместилось')}</span>
                </div>
                <div>
                  <strong>{result.stats.windows}</strong>
                  <span>
                    {t('окон у групп · поздних пар: {late} · в субботу: {saturday}', {
                      late: result.stats.late,
                      saturday: result.stats.saturday,
                    })}
                  </span>
                </div>
              </div>
              {result.removed > 0 && (
                <p className="muted">
                  {t('Будет заменено прежних занятий: {count}', { count: result.removed })}
                </p>
              )}
              <IssueList issues={result.issues} />
              {result.unplaced.length > 0 && (
                <>
                  <h3>{t('Не удалось поставить')}</h3>
                  <ul className="issue-list">
                    {result.unplaced.map((u) => (
                      <li key={u.task.id} className="error">
                        <AlertTriangle size={14} aria-hidden="true" />
                        {subjectName(u.task.subjectId)} · {t(u.task.type)} ·{' '}
                        {u.task.groupIds.map(groupName).join(', ')} — {t(u.reason, u.values)}
                      </li>
                    ))}
                  </ul>
                </>
              )}
              <div className="workflow-actions">
                <button
                  className="button primary"
                  onClick={() => {
                    if (commit(result.data)) {
                      setResult(null);
                      onGenerated('Расписание сгенерировано. Проверьте его и опубликуйте.');
                    }
                  }}
                >
                  {t('Применить к черновику')}
                </button>
                <button className="button secondary" onClick={() => setResult(null)}>
                  {t('Отмена')}
                </button>
              </div>
            </div>
          )}
        </section>
      )}

      <section className="workflow-card">
        <div className="workflow-card-title">
          <h2>{t(myTeacher ? 'Моя недельная нагрузка' : 'Нагрузка преподавателей')}</h2>
        </div>
        <div className="table-scroll">
          <table className="plan-table">
            <thead>
              <tr>
                <th>{t('Преподаватель')}</th>
                <th>{t('Пар в неделю по плану')}</th>
                <th>{t('Пар в расписании')}</th>
                <th>{t('Часов за семестр')}</th>
              </tr>
            </thead>
            <tbody>
              {teacherRows
                .filter((r) => (myTeacher ? r.teacherId === myTeacher : r.planned || r.scheduled))
                .map((r) => (
                  <tr key={r.teacherId}>
                    <th scope="row">{data.teachers.find((x) => x.id === r.teacherId)?.name}</th>
                    <td>{r.planned}</td>
                    <td>
                      <span
                        className={`load-badge ${r.planned && r.scheduled < r.planned ? 'over' : 'done'}`}
                      >
                        {r.scheduled}
                      </span>
                    </td>
                    <td>{r.hours}</td>
                  </tr>
                ))}
            </tbody>
          </table>
        </div>
      </section>

      {editing && (
        <PlanForm
          data={data}
          item={editing === 'new' ? undefined : editing}
          onClose={() => setEditing(null)}
          onSave={(item) => {
            if (
              commit({
                ...data,
                plan: plan.some((p) => p.id === item.id)
                  ? plan.map((p) => (p.id === item.id ? item : p))
                  : [...plan, item],
              })
            )
              setEditing(null);
          }}
        />
      )}
    </section>
  );
}
