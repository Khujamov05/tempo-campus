import { describe, expect, it } from 'vitest';
import {
  createDemo,
  groupsOf,
  parseData,
  validateLesson,
  DEFAULT_SETTINGS,
  type Data,
  type PlanItem,
} from './model';
import {
  applyHint,
  generateSchedule,
  groupLoads,
  planDemand,
  suggestMoves,
  teacherLoads,
} from './scheduler';

/** Факультет: 4 группы двумя потоками, 6 предметов, 8 аудиторий. */
function faculty(): Data {
  const demo = createDemo();
  const groups = demo.groups.map((g, i) => ({ ...g, size: 24 + i, course: 3 }));
  const plan: PlanItem[] = [];
  const streams = [
    ['g1', 'g2'],
    ['g3', 'g4'],
  ];
  const subjects: [string, number, Partial<Record<string, number>>, boolean][] = [
    ['s1', 6, { Лекция: 30, Практика: 30 }, false],
    ['s2', 5, { Лекция: 30, Лабораторная: 30 }, true],
    ['s3', 4, { Лекция: 15, Семинар: 30 }, false],
    ['s4', 6, { Лекция: 30, Лабораторная: 45 }, true],
    ['s5', 3, { Лекция: 15, Семинар: 15 }, false],
    ['s6', 5, { Лекция: 15, Лабораторная: 30 }, true],
  ];
  streams.forEach((groupIds, n) =>
    subjects.forEach(([subjectId, credits, hours, lab]) =>
      plan.push({
        id: `p${n}-${subjectId}`,
        subjectId,
        groupIds,
        credits,
        weeks: 15,
        hours,
        needs: { Лекция: { screen: true }, ...(lab ? { Лабораторная: { computers: true } } : {}) },
        morning: subjectId === 's4',
      }),
    ),
  );
  return {
    ...demo,
    groups,
    lessons: [],
    plan,
    settings: { ...DEFAULT_SETTINGS },
    rooms: [
      { name: '301', seats: 60, computers: 0, screen: true },
      { name: '302', seats: 60, computers: 0, screen: true },
      { name: '204', seats: 30, computers: 0, screen: false },
      { name: '205', seats: 30, computers: 0, screen: false },
      { name: '112', seats: 30, computers: 0, screen: true },
      { name: '206', seats: 30, computers: 30, screen: true },
      { name: '207', seats: 28, computers: 28, screen: false },
      { name: '208', seats: 30, computers: 30, screen: true },
    ],
  };
}

describe('учебный план', () => {
  it('переводит кредиты и часы в пары в неделю, половину — через неделю', () => {
    const d = planDemand(
      {
        id: 'x',
        subjectId: 's1',
        groupIds: ['g1'],
        credits: 5,
        weeks: 15,
        hours: { Лекция: 30, Практика: 45, Лабораторная: 14 },
      },
      DEFAULT_SETTINGS,
    );
    expect(d.total).toBe(150);
    expect(d.auditory).toBe(89);
    expect(d.selfStudy).toBe(61);
    const by = Object.fromEntries(d.demands.map((x) => [x.type, x]));
    expect([by['Лекция'].every, by['Лекция'].half]).toEqual([1, 0]);
    expect([by['Практика'].every, by['Практика'].half]).toEqual([1, 1]);
    expect([by['Лабораторная'].every, by['Лабораторная'].half]).toEqual([0, 1]);
    expect(d.issues).toEqual([]);
  });
  it('сообщает, если аудиторных часов больше, чем даёт кредит', () => {
    const d = planDemand(
      { id: 'x', subjectId: 's1', groupIds: ['g1'], credits: 1, weeks: 15, hours: { Лекция: 60 } },
      DEFAULT_SETTINGS,
    );
    expect(d.issues.some((i) => i.level === 'error')).toBe(true);
  });
  it('считает нагрузку групп и сохраняется через импорт', () => {
    const data = faculty();
    const loads = groupLoads(data);
    expect(loads.every((l) => l.week <= 15)).toBe(true);
    expect(loads[0].week).toBeGreaterThan(8);
    expect(() => parseData(JSON.stringify(data))).not.toThrow();
    expect(() =>
      parseData(JSON.stringify({ ...data, plan: [{ ...data.plan![0], groupIds: ['nope'] }] })),
    ).toThrow();
  });
});

describe('генератор расписания', () => {
  it('расставляет весь план факультета без пересечений и с лимитами', () => {
    const data = faculty();
    const result = generateSchedule(data, { groupIds: ['g1', 'g2', 'g3', 'g4'] });
    expect(result.unplaced).toEqual([]);
    expect(result.issues.filter((i) => i.level === 'error')).toEqual([]);
    for (const l of result.data.lessons) expect(validateLesson(l, result.data)).toBeNull();
    // Лекции потока — одним занятием на обе группы.
    const lectures = result.created.filter((l) => l.type === 'Лекция');
    expect(lectures.every((l) => groupsOf(l).length === 2)).toBe(true);
    // Лабораторные — только в компьютерных классах.
    const labs = result.created.filter((l) => l.type === 'Лабораторная');
    expect(labs.every((l) => ['206', '207', '208'].includes(l.room))).toBe(true);
    for (const g of ['g1', 'g2', 'g3', 'g4']) {
      for (const bit of ['odd', 'even'] as const) {
        const mine = result.data.lessons.filter(
          (l) => groupsOf(l).includes(g) && (l.frequency === 'every' || l.frequency === bit),
        );
        expect(mine.length).toBeLessThanOrEqual(15);
        for (let d = 0; d < 6; d++)
          expect(mine.filter((l) => l.day === d).length).toBeLessThanOrEqual(4);
      }
    }
    expect(() => parseData(JSON.stringify(result.data))).not.toThrow();
    expect(result.stats.windows).toBeLessThanOrEqual(4);
  });
  it('учитывает недоступность преподавателя и закреплённые пары', () => {
    const data = faculty();
    data.teachers = data.teachers.map((t) =>
      t.id === 't2' ? { ...t, unavailable: ['0:1', '0:2', '0:3', '1:1', '1:2'] } : t,
    );
    const first = generateSchedule(data, { groupIds: ['g1', 'g2'] });
    const lock = first.created.find((l) => l.type === 'Лекция')!;
    const locked = {
      ...first.data,
      lessons: first.data.lessons.map((l) => (l.id === lock.id ? { ...l, locked: true } : l)),
    };
    const second = generateSchedule(locked, { groupIds: ['g1', 'g2'] });
    expect(second.data.lessons.some((l) => l.id === lock.id && l.day === lock.day)).toBe(true);
    expect(second.unplaced).toEqual([]);
    for (const l of second.data.lessons) {
      if (l.teacherId !== 't2' && !(l.subjectId === 's2' || l.subjectId === 's6')) continue;
      const busy = ['0:1', '0:2', '0:3', '1:1', '1:2'];
      const period = ['08:30', '10:00', '11:30', '13:30', '15:00', '16:30'].indexOf(l.start) + 1;
      if (l.teacherId === 't2') expect(busy).not.toContain(`${l.day}:${period}`);
    }
    // Плановых пар не стало больше: закреплённая заменила одну из задач.
    expect(second.data.lessons.length).toBe(first.data.lessons.length);
  });
  it('не ставит пары сверх лимита и объясняет, что не поместилось', () => {
    const data = faculty();
    data.settings = { ...DEFAULT_SETTINGS, maxPairsPerWeek: 6 };
    const result = generateSchedule(data, { groupIds: ['g1'] });
    expect(result.issues.some((i) => i.key.startsWith('Группа {group}'))).toBe(true);
    expect(result.unplaced.length).toBeGreaterThan(0);
    expect(result.unplaced[0].reason).toBeTruthy();
  });
  it('справляется с большим факультетом за разумное время', () => {
    const base = faculty();
    const groups = Array.from({ length: 16 }, (_, i) => ({
      id: `G${i}`,
      name: `KIDT-${300 + i}`,
      description: 'Kompyuter injiniringi',
      size: 25,
    }));
    const plan = (base.plan ?? [])
      .filter((p) => p.id.startsWith('p0'))
      .flatMap((p) =>
        Array.from({ length: 8 }, (_, s) => ({
          ...p,
          id: `${p.id}-${s}`,
          groupIds: [`G${2 * s}`, `G${2 * s + 1}`],
        })),
      );
    const rooms = [
      ...(base.rooms ?? []),
      ...Array.from({ length: 10 }, (_, i) => ({
        name: `B${i}`,
        seats: i < 4 ? 60 : 30,
        computers: i >= 7 ? 30 : 0,
        screen: true,
      })),
    ];
    const teachers = [
      ...base.teachers,
      ...Array.from({ length: 12 }, (_, i) => ({
        id: `T${i}`,
        name: `Teacher ${i}`,
        department: 'CS',
      })),
    ];
    // Разные преподаватели для разных потоков, иначе один лектор физически не успеет.
    const planned = plan.map((p, i) => ({
      ...p,
      teachers: {
        Лекция: `T${i % 12}`,
        Практика: `T${(i + 5) % 12}`,
        Семинар: `T${(i + 5) % 12}`,
        Лабораторная: `T${(i + 7) % 12}`,
      },
    }));
    const data = { ...base, groups, plan: planned, rooms, teachers, lessons: [] };
    const started = Date.now();
    const result = generateSchedule(data, { groupIds: groups.map((g) => g.id) });
    expect(Date.now() - started).toBeLessThan(15000);
    for (const l of result.data.lessons) expect(validateLesson(l, result.data)).toBeNull();
    expect(result.created.length).toBeGreaterThan(100);
  }, 30000);
});

describe('подсказки переноса', () => {
  it('показывает свободные слоты, причины занятости и применяет перенос', () => {
    const data = generateSchedule(faculty(), { groupIds: ['g1', 'g2', 'g3', 'g4'] }).data;
    const lesson = data.lessons.find((l) => l.type === 'Семинар' && l.groupId === 'g1')!;
    const hints = suggestMoves(data, lesson.id);
    expect(hints.slots).toHaveLength(36);
    expect(hints.slots.filter((s) => s.status === 'current')).toHaveLength(1);
    const free = hints.slots.find((s) => s.status === 'best' || s.status === 'ok')!;
    expect(free).toBeTruthy();
    const blocked = hints.slots.filter((s) => s.status === 'blocked');
    expect(blocked.every((s) => s.reasons.length > 0)).toBe(true);
    const moved = applyHint(data, lesson.id, free);
    const after = moved.lessons.find((l) => l.id === lesson.id)!;
    expect(after.day).toBe(free.day);
    expect(validateLesson(after, moved)).toBeNull();
    for (const s of hints.slots.filter((x) => x.status === 'swap')) {
      const swapped = applyHint(data, lesson.id, s);
      for (const l of swapped.lessons) expect(validateLesson(l, swapped)).toBeNull();
    }
  });
  it('считает нагрузку преподавателей по плану и расписанию', () => {
    const data = generateSchedule(faculty(), { groupIds: ['g1', 'g2', 'g3', 'g4'] }).data;
    const loads = teacherLoads(data);
    const t2 = loads.find((l) => l.teacherId === 't2')!;
    expect(t2.planned).toBeGreaterThan(0);
    expect(t2.scheduled).toBe(t2.planned);
  });
});

describe('разовый перенос', () => {
  it('предлагает свободные пары на дату без конфликтов', async () => {
    const { freeOccurrenceSlots } = await import('./scheduler');
    const { exceptionConflicts, lessonsOn, LESSON_PERIODS } = await import('./model');
    const data = generateSchedule(faculty(), { groupIds: ['g1', 'g2', 'g3', 'g4'] }).data;
    const date = '2026-12-21';
    const occurrence = lessonsOn(data, date)[0];
    const change = {
      lessonId: occurrence.templateId!,
      originalDate: date,
      date: '2026-12-25',
      ...LESSON_PERIODS[0],
      room: occurrence.room,
      cancelled: false,
      reason: 'test',
    };
    const slots = freeOccurrenceSlots(data, change);
    expect(slots.length).toBeGreaterThan(0);
    for (const s of slots)
      expect(
        exceptionConflicts(data, { ...change, ...LESSON_PERIODS[s.period], room: s.room }),
      ).toEqual([]);
    expect(freeOccurrenceSlots(data, { ...change, date: '2026-12-27' })).toEqual([]);
  });
});
