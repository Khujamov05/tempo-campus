/**
 * Генерация расписания факультета по учебному плану и подсказки переноса пар.
 *
 * Модель: 1 кредит = hoursPerCredit академических часов (по умолчанию 30), 1 пара = 2 часа.
 * Пар в неделю = аудиторные часы вида занятий / 2 / недель семестра. Дробная половина
 * ставится через неделю (числитель/знаменатель). Лекции читаются потоку целиком,
 * практика, семинары и лабораторные — каждой группе отдельно.
 *
 * Жёсткие правила: нет пересечений группы, преподавателя и аудитории с учётом чётности недель,
 * аудитория подходит по местам и оснащению, преподаватель доступен, не больше maxPairsPerDay
 * пар в день и maxPairsPerWeek пар в неделю у группы.
 * Мягкие правила (штрафы): окна у студентов и преподавателей, поздние пары и суббота,
 * трудные предметы после третьей пары, один предмет дважды в день, практика раньше лекции
 * в неделе, перекос нагрузки по дням, лишние места и компьютеры в аудитории.
 */
import {
  LESSON_PERIODS,
  TYPES,
  fits,
  groupsOf,
  teachersOf,
  minutes,
  roomKey,
  settingsOf,
  uid,
  validateLesson,
  exceptionConflicts,
  type Data,
  type Frequency,
  type Lesson,
  type LessonException,
  type LessonType,
  type PlanItem,
  type PlanSettings,
  type Room,
} from './model';

export const PERIOD_COUNT = LESSON_PERIODS.length;
const SLOTS = 6 * PERIOD_COUNT;
const BITS: Record<Frequency, number> = { every: 3, odd: 1, even: 2 };

export interface Issue {
  level: 'error' | 'warning';
  /** Русский шаблон сообщения: ключ перевода. */
  key: string;
  values?: Record<string, string | number>;
}

export interface Demand {
  type: LessonType;
  hours: number;
  /** Точное число пар в неделю по плану. */
  perWeek: number;
  /** Пар каждую неделю. */
  every: number;
  /** Пар через неделю (0 или 1). */
  half: number;
  /** Часов выйдет по расписанию. */
  scheduledHours: number;
}

export function planDemand(item: PlanItem, settings: PlanSettings) {
  const issues: Issue[] = [];
  const demands: Demand[] = [];
  let auditory = 0;
  for (const type of TYPES) {
    const hours = item.hours[type] ?? 0;
    if (!hours) continue;
    auditory += hours;
    const perWeek = hours / 2 / item.weeks;
    let every = Math.floor(perWeek + 1e-9);
    const rest = perWeek - every;
    let half = 0;
    if (rest >= 0.75 - 1e-9) every += 1;
    else if (rest >= 0.25 - 1e-9) half = 1;
    const scheduledHours = (every + half / 2) * 2 * item.weeks;
    demands.push({ type, hours, perWeek, every, half, scheduledHours });
    if (Math.abs(scheduledHours - hours) >= 2)
      issues.push({
        level: 'warning',
        key: '{type}: по плану {plan} ч, по расписанию выйдет {actual} ч',
        values: { type, plan: hours, actual: scheduledHours },
      });
  }
  const total = item.credits * settings.hoursPerCredit;
  if (!auditory) issues.push({ level: 'warning', key: 'Не указаны аудиторные часы' });
  if (auditory > total)
    issues.push({
      level: 'error',
      key: 'Аудиторных часов ({auditory}) больше, чем даёт {credits} кредитов ({total} ч)',
      values: { auditory, credits: item.credits, total },
    });
  return { demands, auditory, total, selfStudy: Math.max(0, total - auditory), issues };
}

export interface GroupLoad {
  groupId: string;
  odd: number;
  even: number;
  /** Нагрузка самой загруженной недели. */
  week: number;
  limit: number;
}

/** Нагрузка групп по учебному плану плюс ручные занятия вне плана. */
export function groupLoads(data: Data): GroupLoad[] {
  const settings = settingsOf(data);
  return data.groups.map((group) => {
    let every = 0;
    let half = 0;
    for (const item of data.plan ?? []) {
      if (!item.groupIds.includes(group.id)) continue;
      for (const d of planDemand(item, settings).demands) {
        every += d.every;
        half += d.half;
      }
    }
    let odd = every + Math.ceil(half / 2);
    let even = every + Math.floor(half / 2);
    for (const l of data.lessons) {
      if (l.planId || !groupsOf(l).includes(group.id)) continue;
      if (l.frequency !== 'even') odd += 1;
      if (l.frequency !== 'odd') even += 1;
    }
    return {
      groupId: group.id,
      odd,
      even,
      week: Math.max(odd, even),
      limit: settings.maxPairsPerWeek,
    };
  });
}

export interface Task {
  id: string;
  planId?: string;
  subjectId: string;
  type: LessonType;
  groupIds: string[];
  teacherIds: string[];
  seats?: number;
  computers: number;
  screen: boolean;
  features: string[];
  /** Через неделю: ставится на нечётные или чётные недели. */
  half: boolean;
  morning: boolean;
}

export interface Placement {
  day: number;
  period: number;
  frequency: Frequency;
  room: Room;
}

/** Занятость ресурсов по слотам «день × пара» с битами нечётной (1) и чётной (2) недели. */
class State {
  occ = new Map<string, Uint8Array>();
  /** Сколько пар предмета у группы в день: `${groupId}|${subjectId}` → [6]. */
  subjectDays = new Map<string, number[]>();
  /** Дни лекций и остальных занятий строки плана у группы. */
  planDays = new Map<string, number[]>();
  constructor(
    public data: Data,
    public settings: PlanSettings,
    public rooms: Room[],
  ) {}
  grid(key: string) {
    let g = this.occ.get(key);
    if (!g) this.occ.set(key, (g = new Uint8Array(SLOTS)));
    return g;
  }
  bits(key: string, day: number, period: number) {
    return this.occ.get(key)?.[day * PERIOD_COUNT + period] ?? 0;
  }
  counter(map: Map<string, number[]>, key: string) {
    let c = map.get(key);
    if (!c) map.set(key, (c = [0, 0, 0, 0, 0, 0]));
    return c;
  }
  mark(keys: string[], day: number, period: number, bits: number, on: boolean) {
    for (const key of keys) {
      const g = this.grid(key);
      const i = day * PERIOD_COUNT + period;
      g[i] = on ? g[i] | bits : g[i] & ~bits;
    }
  }
  apply(task: Task, p: Placement, on: boolean) {
    const keys = [
      ...task.groupIds.map((g) => `g:${g}`),
      ...task.teacherIds.map((t) => `t:${t}`),
      `r:${roomKey(p.room.name)}`,
    ];
    this.mark(keys, p.day, p.period, BITS[p.frequency], on);
    const delta = on ? 1 : -1;
    for (const g of task.groupIds) {
      this.counter(this.subjectDays, `${g}|${task.subjectId}`)[p.day] += delta;
      if (task.planId)
        this.counter(
          this.planDays,
          `${g}|${task.planId}|${task.type === 'Лекция' ? 'lecture' : 'class'}`,
        )[p.day] += delta;
    }
  }
  /** Занятие вне генерации (ручное, закреплённое или другой группы) — препятствие. */
  addFixed(lesson: Lesson) {
    const keys = [
      ...groupsOf(lesson).map((g) => `g:${g}`),
      ...teachersOf(lesson, this.data).map((t) => `t:${t}`),
      `r:${roomKey(lesson.room)}`,
    ];
    for (let p = 0; p < PERIOD_COUNT; p++) {
      const period = LESSON_PERIODS[p];
      if (
        minutes(lesson.start) < minutes(period.end) &&
        minutes(lesson.end) > minutes(period.start)
      ) {
        this.mark(keys, lesson.day, p, BITS[lesson.frequency], true);
        for (const g of groupsOf(lesson)) {
          this.counter(this.subjectDays, `${g}|${lesson.subjectId}`)[lesson.day] += 1;
          if (lesson.planId)
            this.counter(
              this.planDays,
              `${g}|${lesson.planId}|${lesson.type === 'Лекция' ? 'lecture' : 'class'}`,
            )[lesson.day] += 1;
        }
      }
    }
  }
  /** Пар у ресурса в день для нечётной/чётной недели. */
  dayCount(key: string, day: number, bit: number) {
    let n = 0;
    for (let p = 0; p < PERIOD_COUNT; p++) if (this.bits(key, day, p) & bit) n++;
    return n;
  }
  weekCount(key: string, bit: number) {
    let n = 0;
    for (let d = 0; d < 6; d++) n += this.dayCount(key, d, bit);
    return n;
  }
  gaps(key: string, day: number, extra = -1) {
    let first = -1;
    let last = -1;
    let used = 0;
    for (let p = 0; p < PERIOD_COUNT; p++) {
      if (this.bits(key, day, p) || p === extra) {
        if (first < 0) first = p;
        last = p;
        used++;
      }
    }
    return first < 0 ? 0 : last - first + 1 - used;
  }
}

export type Blocker =
  | { kind: 'group'; lessonKey?: string }
  | { kind: 'teacher' }
  | { kind: 'unavailable' }
  | { kind: 'dayLimit'; count: number }
  | { kind: 'weekLimit' }
  | { kind: 'teacherDayLimit' }
  | { kind: 'room' }
  | { kind: 'day' };

function unavailable(data: Data, teacherIds: string[], day: number, period: number) {
  return teacherIds.some((id) =>
    data.teachers.find((t) => t.id === id)?.unavailable?.includes(`${day}:${period + 1}`),
  );
}

/** Почему слот нельзя занять (без учёта аудитории). Пустой список — слот свободен. */
function slotBlockers(
  state: State,
  task: Task,
  day: number,
  period: number,
  frequency: Frequency,
): Blocker[] {
  const out: Blocker[] = [];
  const bits = BITS[frequency];
  if (day === 5 && !state.settings.saturday) return [{ kind: 'day' }];
  if (task.groupIds.some((g) => state.bits(`g:${g}`, day, period) & bits))
    out.push({ kind: 'group' });
  if (task.teacherIds.some((t) => state.bits(`t:${t}`, day, period) & bits))
    out.push({ kind: 'teacher' });
  if (unavailable(state.data, task.teacherIds, day, period)) out.push({ kind: 'unavailable' });
  for (const bit of [1, 2]) {
    if (!(bits & bit)) continue;
    for (const g of task.groupIds) {
      const n = state.dayCount(`g:${g}`, day, bit);
      if (n >= state.settings.maxPairsPerDay && !(state.bits(`g:${g}`, day, period) & bit)) {
        if (!out.some((b) => b.kind === 'dayLimit')) out.push({ kind: 'dayLimit', count: n });
      }
      if (state.weekCount(`g:${g}`, bit) >= state.settings.maxPairsPerWeek)
        if (!out.some((b) => b.kind === 'weekLimit')) out.push({ kind: 'weekLimit' });
    }
    for (const t of task.teacherIds) {
      const max = state.data.teachers.find((x) => x.id === t)?.maxPerDay;
      if (max && state.dayCount(`t:${t}`, day, bit) >= max)
        if (!out.some((b) => b.kind === 'teacherDayLimit')) out.push({ kind: 'teacherDayLimit' });
    }
  }
  return out;
}

function fittingRooms(state: State, task: Task) {
  return state.rooms
    .filter((r) => fits(task, r))
    .sort((a, b) => a.seats - b.seats || a.computers - b.computers);
}

function roomFree(state: State, room: Room, day: number, period: number, frequency: Frequency) {
  return !(state.bits(`r:${roomKey(room.name)}`, day, period) & BITS[frequency]);
}

const PERIOD_COST = [0, 0, 0, 1, 3, 6];

/** Штраф за постановку задачи в слот при текущем состоянии (без самой задачи). */
function placementCost(state: State, task: Task, p: Placement) {
  const { day, period } = p;
  let cost = PERIOD_COST[period] ?? 6;
  if (day === 5) cost += 6;
  if (task.morning) cost += period >= 3 ? 5 : period === 2 ? 1 : 0;
  if (task.type === 'Лекция' && period >= 4) cost += 2;
  for (const g of task.groupIds) {
    const key = `g:${g}`;
    cost += 6 * (state.gaps(key, day, period) - state.gaps(key, day));
    // Компактные дни по 2–3 пары лучше, чем одна пара в отдельный день или четыре подряд.
    const busy = state.dayCount(key, day, BITS[p.frequency] === 2 ? 2 : 1);
    cost += busy === 0 ? 2 : busy >= 3 ? 5 : 0;
    const same = state.subjectDays.get(`${g}|${task.subjectId}`)?.[day] ?? 0;
    cost += 8 * same;
    if (task.planId) {
      const lectures = state.planDays.get(`${g}|${task.planId}|lecture`) ?? [];
      const classes = state.planDays.get(`${g}|${task.planId}|class`) ?? [];
      if (task.type !== 'Лекция' && lectures.some((n, d) => n > 0 && d > day)) cost += 4;
      if (task.type === 'Лекция' && classes.some((n, d) => n > 0 && d < day)) cost += 4;
    }
    if (task.half) {
      const other = state.bits(key, day, period);
      if (other && other !== 3) cost -= 2;
    }
  }
  for (const t of task.teacherIds) {
    const key = `t:${t}`;
    cost += 2 * (state.gaps(key, day, period) - state.gaps(key, day));
    cost += 0.5 * state.dayCount(key, day, 3);
  }
  const room = p.room;
  if (task.seats) cost += (2 * (room.seats - task.seats)) / room.seats;
  if (!task.computers && room.computers) cost += 3;
  if (!task.screen && room.screen) cost += 0.3;
  return cost;
}

interface Candidate extends Placement {
  cost: number;
}

function candidates(state: State, task: Task, rooms: Room[]): Candidate[] {
  const out: Candidate[] = [];
  const parities: Frequency[] = task.half ? ['odd', 'even'] : ['every'];
  for (let day = 0; day < 6; day++)
    for (let period = 0; period < PERIOD_COUNT; period++)
      for (const frequency of parities) {
        if (slotBlockers(state, task, day, period, frequency).length) continue;
        let best: Candidate | null = null;
        for (const room of rooms) {
          if (!roomFree(state, room, day, period, frequency)) continue;
          const c = { day, period, frequency, room, cost: 0 };
          c.cost = placementCost(state, task, c);
          if (!best || c.cost < best.cost) best = c;
        }
        if (best) out.push(best);
      }
  return out;
}

export interface GenerateOptions {
  /** Группы, для которых составляется расписание (весь факультет или выбранные). */
  groupIds: string[];
  /** Удалить ручные занятия этих групп (кроме закреплённых). */
  replaceManual?: boolean;
  /** Проходов улучшения после жадной расстановки. */
  passes?: number;
}

export interface Unplaced {
  task: Task;
  reason: string;
  values?: Record<string, string | number>;
}

export interface GenerateResult {
  data: Data;
  created: Lesson[];
  removed: number;
  unplaced: Unplaced[];
  issues: Issue[];
  stats: { windows: number; late: number; saturday: number; cost: number };
}

function teacherFor(item: PlanItem, type: LessonType, data: Data) {
  const subject = data.subjects.find((s) => s.id === item.subjectId)!;
  const id =
    item.teachers?.[type] ??
    (type === 'Лекция'
      ? subject.teacherId
      : (subject.additionalTeacherIds?.[0] ?? subject.teacherId));
  return id ? [id] : [];
}

/** Задачи (отдельные пары в неделю) по строкам плана с учётом уже закреплённых занятий. */
export function buildTasks(data: Data, items: PlanItem[], kept: Lesson[]) {
  const settings = settingsOf(data);
  const tasks: Task[] = [];
  const issues: Issue[] = [];
  for (const item of items) {
    const subject = data.subjects.find((s) => s.id === item.subjectId)!;
    const demand = planDemand(item, settings);
    issues.push(
      ...demand.issues.map((i) => ({ ...i, values: { ...i.values, subject: subject.name } })),
    );
    for (const d of demand.demands) {
      const units = d.type === 'Лекция' ? [item.groupIds] : item.groupIds.map((g) => [g]);
      for (const groupIds of units) {
        const sizes = groupIds.map((g) => data.groups.find((x) => x.id === g)?.size);
        const seats = sizes.every((s) => s) ? sizes.reduce((a, b) => a! + b!, 0) : undefined;
        const need = item.needs?.[d.type] ?? {};
        const locked = kept.filter(
          (l) =>
            l.planId === item.id &&
            l.type === d.type &&
            groupsOf(l).length === groupIds.length &&
            groupIds.every((g) => groupsOf(l).includes(g)),
        );
        let every = d.every - locked.filter((l) => l.frequency === 'every').length;
        let half = d.half - locked.filter((l) => l.frequency !== 'every').length;
        if (half < 0) every += half;
        every = Math.max(0, every);
        half = Math.max(0, half);
        const base = {
          planId: item.id,
          subjectId: item.subjectId,
          type: d.type,
          groupIds,
          teacherIds: teacherFor(item, d.type, data),
          seats,
          computers: need.computers ? (seats ?? 1) : 0,
          screen: !!need.screen,
          features: need.features ?? [],
          morning: !!item.morning,
        };
        for (let i = 0; i < every; i++) tasks.push({ ...base, id: uid(), half: false });
        for (let i = 0; i < half; i++) tasks.push({ ...base, id: uid(), half: true });
      }
    }
  }
  return { tasks, issues };
}

function describeFailure(state: State, task: Task): Omit<Unplaced, 'task'> {
  const rooms = fittingRooms(state, task);
  if (!rooms.length)
    return {
      reason: task.screen
        ? 'Нет аудитории под требования: {seats} мест, компьютеров {computers}, нужен экран'
        : 'Нет аудитории под требования: {seats} мест, компьютеров {computers}',
      values: { seats: task.seats ?? '—', computers: task.computers },
    };
  const parities: Frequency[] = task.half ? ['odd', 'even'] : ['every'];
  const kinds = new Set<string>();
  for (let day = 0; day < 6; day++)
    for (let period = 0; period < PERIOD_COUNT; period++)
      for (const f of parities) {
        const b = slotBlockers(state, task, day, period, f);
        if (!b.length) kinds.add('room');
        for (const x of b) kinds.add(x.kind);
      }
  if (kinds.has('weekLimit')) return { reason: 'У группы исчерпан лимит пар в неделю' };
  if (kinds.has('room') && !kinds.has('group'))
    return { reason: 'Все подходящие аудитории заняты в свободное время группы' };
  return {
    reason: 'Нет общего свободного времени у группы, преподавателя и подходящей аудитории',
  };
}

function totalStats(state: State, data: Data, groupIds: string[]) {
  let windows = 0;
  for (const g of groupIds) for (let d = 0; d < 6; d++) windows += state.gaps(`g:${g}`, d);
  let late = 0;
  let saturday = 0;
  for (const l of data.lessons) {
    if (!groupsOf(l).some((g) => groupIds.includes(g))) continue;
    if (minutes(l.start) >= minutes(LESSON_PERIODS[4].start)) late++;
    if (l.day === 5) saturday++;
  }
  return { windows, late, saturday };
}

export function generateSchedule(data: Data, options: GenerateOptions): GenerateResult {
  const settings = settingsOf(data);
  const rooms = data.rooms ?? [];
  const issues: Issue[] = [];
  const scopeSet = new Set(options.groupIds);
  const items = (data.plan ?? []).filter((i) => i.groupIds.some((g) => scopeSet.has(g)));
  for (const i of items) for (const g of i.groupIds) scopeSet.add(g);
  const scope = [...scopeSet];
  const planIds = new Set(items.map((i) => i.id));
  const removable = (l: Lesson) =>
    !l.locked &&
    ((l.planId !== undefined && planIds.has(l.planId)) ||
      (!!options.replaceManual && !l.planId && groupsOf(l).every((g) => scopeSet.has(g))));
  const kept = data.lessons.filter((l) => !removable(l));
  const removed = data.lessons.length - kept.length;
  if (!rooms.length)
    issues.push({
      level: 'error',
      key: 'Заполните паспорта аудиторий: без них генерация невозможна',
    });
  for (const g of scope) {
    const group = data.groups.find((x) => x.id === g);
    if (group && !group.size)
      issues.push({
        level: 'warning',
        key: 'Не указан размер группы {group}: аудитории подбираются без учёта мест',
        values: { group: group.name },
      });
  }
  const base = { ...data, lessons: kept };
  for (const load of groupLoads({ ...data, lessons: kept })) {
    if (scopeSet.has(load.groupId) && load.week > load.limit)
      issues.push({
        level: 'error',
        key: 'Группа {group}: {count} пар в неделю при лимите {limit}',
        values: {
          group: data.groups.find((g) => g.id === load.groupId)!.name,
          count: load.week,
          limit: load.limit,
        },
      });
  }
  const built = buildTasks(base, items, kept);
  issues.push(...built.issues);
  const state = new State(base, settings, rooms);
  for (const l of kept) state.addFixed(l);
  const tasks = built.tasks;
  const roomLists = new Map(tasks.map((t) => [t.id, fittingRooms(state, t)]));
  const placed = new Map<string, Placement>();
  const unplaced: Unplaced[] = [];

  // Сначала потоковые лекции, затем занятия с особыми аудиториями, затем остальное;
  // внутри уровня — задачи с наименьшим числом вариантов (самые «трудные»).
  const tier = (t: Task) =>
    t.groupIds.length > 1
      ? 0
      : t.computers || t.features.length || t.screen
        ? 1
        : t.type === 'Лекция'
          ? 2
          : 3;
  const restricted = (t: Task) =>
    t.teacherIds.reduce(
      (n, id) => n + (data.teachers.find((x) => x.id === id)?.unavailable?.length ?? 0),
      0,
    );
  const queue = [...tasks].sort(
    (a, b) =>
      tier(a) - tier(b) ||
      roomLists.get(a.id)!.length - roomLists.get(b.id)!.length ||
      restricted(b) - restricted(a) ||
      Number(b.morning) - Number(a.morning),
  );
  const byId = new Map(tasks.map((t) => [t.id, t]));

  for (const task of queue) {
    const options_ = candidates(state, task, roomLists.get(task.id)!);
    if (options_.length) {
      const best = options_.reduce((a, b) => (b.cost < a.cost ? b : a));
      placed.set(task.id, best);
      state.apply(task, best, true);
      continue;
    }
    // Ремонт: вытеснить одну уже поставленную пару, если её можно переставить.
    let repaired = false;
    for (const [otherId, p] of [...placed]) {
      const other = byId.get(otherId)!;
      const shares =
        other.groupIds.some((g) => task.groupIds.includes(g)) ||
        other.teacherIds.some((t) => task.teacherIds.includes(t)) ||
        roomLists.get(task.id)!.some((r) => r === p.room);
      if (!shares) continue;
      state.apply(other, p, false);
      const mine = candidates(state, task, roomLists.get(task.id)!);
      if (mine.length) {
        const best = mine.reduce((a, b) => (b.cost < a.cost ? b : a));
        state.apply(task, best, true);
        const theirs = candidates(state, other, roomLists.get(other.id)!);
        if (theirs.length) {
          const alt = theirs.reduce((a, b) => (b.cost < a.cost ? b : a));
          state.apply(other, alt, true);
          placed.set(other.id, alt);
          placed.set(task.id, best);
          repaired = true;
          break;
        }
        state.apply(task, best, false);
      }
      state.apply(other, p, true);
    }
    if (!repaired) unplaced.push({ task, ...describeFailure(state, task) });
  }

  // Улучшение: каждую пару снимаем и ставим в лучший доступный слот.
  for (let pass = 0; pass < (options.passes ?? 3); pass++) {
    let improved = false;
    for (const task of queue) {
      const current = placed.get(task.id);
      if (!current) continue;
      state.apply(task, current, false);
      const currentCost = placementCost(state, task, current);
      const opts = candidates(state, task, roomLists.get(task.id)!);
      const best = opts.reduce<Candidate | null>((a, b) => (!a || b.cost < a.cost ? b : a), null);
      const next = best && best.cost < currentCost - 0.01 ? best : current;
      if (next !== current) improved = true;
      state.apply(task, next, true);
      placed.set(task.id, next);
    }
    if (!improved) break;
  }

  const created: Lesson[] = [];
  let cost = 0;
  for (const task of queue) {
    const p = placed.get(task.id);
    if (!p) continue;
    state.apply(task, p, false);
    cost += placementCost(state, task, p);
    state.apply(task, p, true);
    const period = LESSON_PERIODS[p.period];
    const [groupId, ...extraGroups] = task.groupIds;
    created.push({
      id: uid(),
      planId: task.planId,
      subjectId: task.subjectId,
      ...(task.teacherIds[0] ? { teacherId: task.teacherIds[0] } : {}),
      groupId,
      ...(extraGroups.length ? { extraGroups } : {}),
      day: p.day,
      start: period.start,
      end: period.end,
      room: p.room.name,
      type: task.type,
      frequency: p.frequency,
      note: '',
      ...(task.seats ? { seats: task.seats } : {}),
      ...(task.computers ? { computers: task.computers } : {}),
      ...(task.screen ? { screen: true } : {}),
      ...(task.features.length ? { features: task.features } : {}),
    });
  }
  const keptIds = new Set(kept.map((l) => l.id));
  const next: Data = {
    ...data,
    lessons: [...kept, ...created],
    // Разовые переносы удалённых пар теряют смысл вместе с ними.
    ...(data.exceptions
      ? { exceptions: data.exceptions.filter((e) => keptIds.has(e.lessonId)) }
      : {}),
  };
  for (const lesson of created) {
    const error = validateLesson(lesson, next);
    if (error) throw new Error(`Генератор нарушил правило: ${error}`);
  }
  return {
    data: next,
    created,
    removed,
    unplaced,
    issues,
    stats: { ...totalStats(state, next, scope), cost: Math.round(cost) },
  };
}

// ——— Подсказки переноса ———

export interface Reason {
  key: string;
  values?: Record<string, string | number>;
}

export interface SlotHint {
  day: number;
  period: number;
  status: 'current' | 'best' | 'ok' | 'swap' | 'blocked';
  room?: string;
  cost?: number;
  /** Пара, с которой можно поменяться местами. */
  swapWith?: string;
  reasons: Reason[];
}

export interface MoveHints {
  slots: SlotHint[];
  /** Другие подходящие свободные аудитории в текущем слоте. */
  rooms: { name: string; seats: number; computers: number; screen: boolean }[];
}

function taskFromLesson(lesson: Lesson, data: Data): Task {
  return {
    id: lesson.id,
    planId: lesson.planId,
    subjectId: lesson.subjectId,
    type: lesson.type,
    groupIds: groupsOf(lesson),
    teacherIds: teachersOf(lesson, data),
    seats: lesson.seats,
    computers: lesson.computers ?? 0,
    screen: !!lesson.screen,
    features: lesson.features ?? [],
    half: lesson.frequency !== 'every',
    morning: !!data.plan?.find((p) => p.id === lesson.planId)?.morning,
  };
}

const overlaps = (l: Lesson, day: number, period: number, frequency: Frequency) =>
  l.day === day &&
  minutes(l.start) < minutes(LESSON_PERIODS[period].end) &&
  minutes(l.end) > minutes(LESSON_PERIODS[period].start) &&
  (l.frequency === 'every' || frequency === 'every' || l.frequency === frequency);

/** Все варианты «день + пара + аудитория» для переноса занятия-шаблона. */
export function suggestMoves(data: Data, lessonId: string): MoveHints {
  const lesson = data.lessons.find((l) => l.id === lessonId);
  if (!lesson) return { slots: [], rooms: [] };
  const settings = settingsOf(data);
  const known = data.rooms ?? [];
  const rooms = known.length
    ? known
    : [...new Set(data.lessons.map((l) => l.room))].map((name) => ({
        name,
        seats: 1000,
        computers: 1000,
        screen: true,
      }));
  const others = data.lessons.filter((l) => l.id !== lessonId);
  const state = new State({ ...data, lessons: others }, settings, rooms);
  for (const l of others) state.addFixed(l);
  const task = taskFromLesson(lesson, data);
  const fitting = rooms
    .filter((r) => fits(task, r))
    .sort((a, b) => a.seats - b.seats || a.computers - b.computers);
  const subjectName = (l: Lesson) => data.subjects.find((s) => s.id === l.subjectId)?.name ?? '';
  const groupName = (l: Lesson) =>
    groupsOf(l)
      .map((id) => data.groups.find((g) => g.id === id)?.name)
      .join(', ');
  const currentPeriod = LESSON_PERIODS.findIndex(
    (p) => p.start === lesson.start && p.end === lesson.end,
  );
  const slots: SlotHint[] = [];
  for (let day = 0; day < 6; day++) {
    for (let period = 0; period < PERIOD_COUNT; period++) {
      if (day === lesson.day && period === currentPeriod) {
        const room = known.find((r) => roomKey(r.name) === roomKey(lesson.room));
        slots.push({
          day,
          period,
          status: 'current',
          room: lesson.room,
          cost: room
            ? placementCost(state, task, { day, period, frequency: lesson.frequency, room })
            : undefined,
          reasons: [],
        });
        continue;
      }
      const blockers = slotBlockers(state, task, day, period, lesson.frequency);
      const reasons: Reason[] = [];
      for (const b of blockers) {
        if (b.kind === 'day') reasons.push({ key: 'Суббота отключена в нормах' });
        if (b.kind === 'group') {
          const l = others.find(
            (o) =>
              overlaps(o, day, period, lesson.frequency) &&
              groupsOf(o).some((g) => task.groupIds.includes(g)),
          );
          reasons.push({
            key: 'Группа занята: {subject}',
            values: { subject: l ? subjectName(l) : '—' },
          });
        }
        if (b.kind === 'teacher') {
          const l = others.find(
            (o) =>
              overlaps(o, day, period, lesson.frequency) &&
              teachersOf(o, data).some((t) => task.teacherIds.includes(t)),
          );
          reasons.push({
            key: 'Преподаватель занят: {subject}, {group}',
            values: { subject: l ? subjectName(l) : '—', group: l ? groupName(l) : '—' },
          });
        }
        if (b.kind === 'unavailable') reasons.push({ key: 'Преподаватель недоступен в это время' });
        if (b.kind === 'dayLimit')
          reasons.push({
            key: 'У группы уже {count} пар в этот день',
            values: { count: b.count },
          });
        if (b.kind === 'teacherDayLimit')
          reasons.push({ key: 'У преподавателя достигнут дневной лимит пар' });
      }
      // Лимит в неделю не мешает переносу: занятие уже учтено в нагрузке.
      const hard = blockers.filter((b) => b.kind !== 'weekLimit');
      if (!hard.length) {
        const free = fitting.filter((r) => roomFree(state, r, day, period, lesson.frequency));
        const preferred =
          free.find((r) => roomKey(r.name) === roomKey(lesson.room)) ??
          free
            .map((room) => ({
              room,
              cost: placementCost(state, task, { day, period, frequency: lesson.frequency, room }),
            }))
            .sort((a, b) => a.cost - b.cost)[0]?.room;
        if (preferred) {
          slots.push({
            day,
            period,
            status: 'ok',
            room: preferred.name,
            cost: placementCost(state, task, {
              day,
              period,
              frequency: lesson.frequency,
              room: preferred,
            }),
            reasons: [],
          });
          continue;
        }
        reasons.push({
          key: fitting.length
            ? 'Все подходящие аудитории заняты'
            : 'Нет аудитории под требования занятия',
        });
      }
      // Обмен: слот занят только одной парой той же группы, и её можно поставить на наше место.
      const groupOnly = hard.every((b) => b.kind === 'group' || b.kind === 'teacher');
      if (groupOnly && currentPeriod >= 0) {
        const blocking = others.filter(
          (o) =>
            overlaps(o, day, period, lesson.frequency) &&
            (groupsOf(o).some((g) => task.groupIds.includes(g)) ||
              teachersOf(o, data).some((t) => task.teacherIds.includes(t))),
        );
        if (blocking.length === 1) {
          const other = blocking[0];
          const a = { ...lesson, day, start: other.start, end: other.end, room: other.room };
          const b = {
            ...other,
            day: lesson.day,
            start: lesson.start,
            end: lesson.end,
            room: lesson.room,
          };
          const trial = {
            ...data,
            lessons: data.lessons.map((l) => (l.id === a.id ? a : l.id === b.id ? b : l)),
          };
          if (!validateLesson(a, trial) && !validateLesson(b, trial)) {
            slots.push({
              day,
              period,
              status: 'swap',
              room: other.room,
              swapWith: other.id,
              reasons: [
                {
                  key: 'Можно поменять местами с: {subject}',
                  values: { subject: subjectName(other) },
                },
              ],
            });
            continue;
          }
        }
      }
      slots.push({ day, period, status: 'blocked', reasons });
    }
  }
  const ok = slots.filter((s) => s.status === 'ok');
  const minCost = Math.min(...ok.map((s) => s.cost ?? Infinity));
  for (const s of ok) if ((s.cost ?? Infinity) <= minCost + 1) s.status = 'best';
  const roomsHere =
    currentPeriod < 0
      ? []
      : fitting
          .filter(
            (r) =>
              roomKey(r.name) !== roomKey(lesson.room) &&
              roomFree(state, r, lesson.day, currentPeriod, lesson.frequency),
          )
          .map(({ name, seats, computers, screen }) => ({ name, seats, computers, screen }));
  return { slots, rooms: roomsHere };
}

/** Применить подсказку: перенос или обмен двух пар. Возвращает новые данные. */
export function applyHint(data: Data, lessonId: string, hint: SlotHint, room?: string): Data {
  const lesson = data.lessons.find((l) => l.id === lessonId)!;
  const period = LESSON_PERIODS[hint.period];
  if (hint.status === 'swap' && hint.swapWith) {
    const other = data.lessons.find((l) => l.id === hint.swapWith)!;
    return {
      ...data,
      lessons: data.lessons.map((l) =>
        l.id === lesson.id
          ? { ...l, day: other.day, start: other.start, end: other.end, room: other.room }
          : l.id === other.id
            ? { ...l, day: lesson.day, start: lesson.start, end: lesson.end, room: lesson.room }
            : l,
      ),
    };
  }
  return {
    ...data,
    lessons: data.lessons.map((l) =>
      l.id === lessonId
        ? {
            ...l,
            day: hint.day,
            start: period.start,
            end: period.end,
            room: room ?? hint.room ?? l.room,
          }
        : l,
    ),
  };
}

/** Нагрузка преподавателя: пар в неделю в расписании и по учебному плану. */
export function teacherLoads(data: Data) {
  const settings = settingsOf(data);
  return data.teachers.map((teacher) => {
    let scheduled = 0;
    for (const l of data.lessons)
      if (teachersOf(l, data).includes(teacher.id)) scheduled += l.frequency === 'every' ? 1 : 0.5;
    let planned = 0;
    let hours = 0;
    for (const item of data.plan ?? []) {
      for (const d of planDemand(item, settings).demands) {
        if (!teacherFor(item, d.type, data).includes(teacher.id)) continue;
        const units = d.type === 'Лекция' ? 1 : item.groupIds.length;
        planned += (d.every + d.half / 2) * units;
        hours += d.hours * units;
      }
    }
    return { teacherId: teacher.id, scheduled, planned, hours };
  });
}

/** Свободные пары и аудитории на выбранную дату для разового переноса (заявка преподавателя). */
export function freeOccurrenceSlots(data: Data, change: LessonException) {
  const lesson = data.lessons.find((l) => l.id === change.lessonId);
  if (!lesson || !/^\d{4}-\d{2}-\d{2}$/.test(change.date)) return [];
  const weekday = (new Date(`${change.date}T12:00:00`).getDay() + 6) % 7;
  if (weekday > 5 || (weekday === 5 && !settingsOf(data).saturday)) return [];
  const names = [
    change.room || lesson.room,
    ...(data.rooms ?? [])
      .filter((r) => fits(lesson, r))
      .sort((a, b) => a.seats - b.seats)
      .map((r) => r.name),
  ].filter((n, i, all) => n && all.findIndex((x) => roomKey(x) === roomKey(n)) === i);
  const out: { period: number; room: string }[] = [];
  LESSON_PERIODS.forEach((period, index) => {
    if (unavailable(data, teachersOf(lesson, data), weekday, index)) return;
    const room = names.find(
      (name) =>
        !exceptionConflicts(data, { ...change, ...period, room: name, cancelled: false }).length,
    );
    if (room) out.push({ period: index, room });
  });
  return out;
}
