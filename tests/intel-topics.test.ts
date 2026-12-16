import { describe, it, expect } from 'vitest';
import { addTopic, archiveTopic, defaultTopics, reorderTopics, resolveTopic, restoreTopic, topicStats, topicStatsAll, topicsOf, updateTopic } from '../src/domain/topics';
import { getSettings, updateSettings } from '../src/data/actions';
import { CYBER_CATEGORIES, GROWTH_CATEGORIES, DEFAULT_SETTINGS } from '../src/data/defaults';

const TODAY = '2026-12-16';
const log = (d: string, category: string, min: number | null) => ({ local_date: d, category, duration_min: min, deleted_at: null });

describe('learning topics', () => {
  it('defaults come from the category lists without "Custom", ids t_<module>_<slug>', () => {
    const cyber = defaultTopics('cyber');
    expect(cyber.map((t) => t.name)).toEqual(CYBER_CATEGORIES.filter((c) => c !== 'Custom'));
    expect(cyber.slice(0, 2).map((t) => t.id)).toEqual(['t_cyber_grc', 't_cyber_iso_27001']);
    expect(defaultTopics('growth').map((t) => t.name)).toEqual(GROWTH_CATEGORIES.filter((c) => c !== 'Custom'));
    expect(defaultTopics('growth')[0].id).toBe('t_growth_english_speaking');
    expect(new Set(cyber.map((t) => t.id)).size).toBe(cyber.length);
    expect(getSettings().learning.topics).toEqual([]); // nothing stored until the first edit
    expect(topicsOf('cyber')).toEqual(cyber);
  });

  it('the first edit materialises both lists; duplicates are rejected case-insensitively', () => {
    const t = addTopic('cyber', { name: '  Malware   analysis ', color: '#123456', icon: 'shield', weeklyTargetMin: 90 });
    expect(t.name).toBe('Malware analysis');
    const stored = getSettings().learning.topics;
    expect(stored.length).toBe(defaultTopics('cyber').length + defaultTopics('growth').length + 1);
    expect(() => addTopic('cyber', { name: 'MALWARE ANALYSIS', color: '', icon: '', weeklyTargetMin: null })).toThrow(/already exists/);
    expect(() => addTopic('cyber', { name: 'grc', color: '', icon: '', weeklyTargetMin: null })).toThrow(/already exists/);
    expect(() => addTopic('cyber', { name: '   ', color: '', icon: '', weeklyTargetMin: null })).toThrow(/name/);
    // Same name in the other module is fine.
    expect(addTopic('growth', { name: 'Malware analysis', color: '', icon: '', weeklyTargetMin: null }).module).toBe('growth');
  });

  it('rename, colour, icon and target; renames are checked', () => {
    const grc = resolveTopic('cyber', 't_cyber_grc')!;
    updateTopic(grc.id, { name: 'Governance & risk', color: '#abcdef', icon: 'briefcase', weeklyTargetMin: 120 });
    expect(resolveTopic('cyber', grc.id)).toMatchObject({ name: 'Governance & risk', color: '#abcdef', icon: 'briefcase', weeklyTargetMin: 120 });
    expect(() => updateTopic(grc.id, { name: 'Auditing' })).toThrow(/already exists/);
    expect(() => updateTopic('nope', { name: 'x' })).toThrow();
  });

  it('archive keeps history resolvable; restore refuses a clash', () => {
    const audit = resolveTopic('cyber', 'auditing')!;
    archiveTopic(audit.id);
    expect(topicsOf('cyber').find((t) => t.id === audit.id)?.archived).toBe(true);
    expect(resolveTopic('cyber', audit.id)?.id).toBe(audit.id); // logs by id still resolve
    expect(resolveTopic('cyber', 'AUDITING')?.id).toBe(audit.id); // legacy name logs too
    const again = addTopic('cyber', { name: 'Auditing', color: '', icon: '', weeklyTargetMin: null }); // name is free while archived
    expect(resolveTopic('cyber', 'auditing')?.id).toBe(again.id); // active wins on name
    expect(() => restoreTopic(audit.id)).toThrow(/already exists/);
    archiveTopic(again.id);
    restoreTopic(audit.id);
    expect(resolveTopic('cyber', audit.id)?.archived).toBe(false);
  });

  it('reorder applies the given order, others follow', () => {
    const ids = topicsOf('growth').map((t) => t.id);
    reorderTopics('growth', [ids[3], ids[0]]);
    const after = topicsOf('growth').map((t) => t.id);
    expect(after.slice(0, 2)).toEqual([ids[3], ids[0]]);
    expect(after.length).toBe(ids.length);
    expect(after.slice(2)).toEqual(ids.filter((id) => id !== ids[3] && id !== ids[0]));
  });

  it('resolveTopic: id first, then case-insensitive name, else null', () => {
    expect(resolveTopic('cyber', 't_cyber_cloud_security')?.name).toBe('Cloud security');
    expect(resolveTopic('cyber', 'cloud SECURITY')?.id).toBe('t_cyber_cloud_security');
    expect(resolveTopic('cyber', 'Something else')).toBeNull();
    expect(resolveTopic('growth', 't_cyber_cloud_security')).toBeNull();
    expect(resolveTopic('cyber', '')).toBeNull();
  });

  it('per-topic stats: minutes, sessions, streak, target progress or null', () => {
    const topics = topicsOf('cyber');
    const logs = [log(TODAY, 't_cyber_cloud_security', 30), log('2026-12-15', 'Cloud security', 20), log('2026-12-14', 'cloud security', null), log('2026-12-01', 't_cyber_cloud_security', 60), log(TODAY, 'Unknown thing', 15), log('2026-12-17', 't_cyber_cloud_security', 99)];
    const { byTopic, unassigned } = topicStatsAll('cyber', logs, TODAY, topics);
    expect(byTopic.get('t_cyber_cloud_security')).toMatchObject({ minutes: 110, sessions: 4, weekMinutes: 50, streak: 3, lastDate: TODAY, targetProgress: null });
    expect(unassigned).toEqual({ minutes: 15, sessions: 1 });
    const malware = topics.find((t) => t.name === 'Malware analysis')!;
    expect(topicStats('cyber', malware.id, [log(TODAY, malware.id, 45)], TODAY, topics)?.targetProgress).toBeCloseTo(0.5);
    expect(topicStats('cyber', 'missing', logs, TODAY, topics)).toBeNull();
  });

  it('settings reset brings the defaults back', () => {
    updateSettings({ learning: { ...DEFAULT_SETTINGS.learning, topics: [] } });
    expect(topicsOf('cyber')).toEqual(defaultTopics('cyber'));
  });
});
