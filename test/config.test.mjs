import test from 'node:test';
import assert from 'node:assert/strict';
import {
  Config,
  DEFAULT_RETENTION_HOURS,
  DEFAULT_SETTINGS_NS,
  DEFAULT_SHORTCUT,
  normalizeConfig,
  retentionHoursOf,
  settingsNamespaceOf,
  settingsSectionFor,
} from '../index.js';
import { DEFAULT_STATE_FILE } from '../store.js';

/** The schema hands a volatile field back as a live reference, not a number. */
const hoursOf = value => value.get();

test('Config supplies the documented defaults', () => {
  const result = Config['~standard'].validate({});
  assert.equal(result.issues, undefined);
  assert.deepEqual(
    { ...result.value, retentionHours: hoursOf(result.value.retentionHours) },
    {
      lang: 'auto',
      stateFile: DEFAULT_STATE_FILE,
      shortcut: DEFAULT_SHORTCUT,
      retentionHours: DEFAULT_RETENTION_HOURS,
      relayQuestions: true,
    },
  );
});

test('retentionHours is volatile so /settings can edit it while running', () => {
  assert.equal(Config.dict.retentionHours.meta.volatile, true);
  // Only the inbox window is editable from the settings screen; the other
  // knobs keep needing the config file, so a form cannot rewrite paths.
  for (const key of ['lang', 'stateFile', 'shortcut', 'relayQuestions']) {
    assert.notEqual(Config.dict[key].meta.volatile, true, `${key} must not be volatile`);
  }
  const result = Config['~standard'].validate({});
  assert.equal(typeof hoursOf(result.value.retentionHours), 'number');
});

test('Config accepts every documented knob', () => {
  const result = Config['~standard'].validate({
    lang: 'zh',
    stateFile: '~/workspace-sidebar.json',
    shortcut: 'off',
    retentionHours: 0,
    relayQuestions: false,
  });
  assert.equal(result.issues, undefined);
  assert.equal(result.value.lang, 'zh');
  assert.equal(result.value.stateFile, '~/workspace-sidebar.json');
  assert.equal(result.value.shortcut, 'off');
  assert.equal(hoursOf(result.value.retentionHours), 0);
  assert.equal(result.value.relayQuestions, false);
});

test('Config rejects a wrong type instead of silently accepting it', () => {
  // Range handling stays in normalizeConfig (a number outside the window is
  // clamped); the host schema is only responsible for the declared types.
  const result = Config['~standard'].validate({ retentionHours: 'many' });
  assert.ok(Array.isArray(result.issues));
  assert.ok(result.issues.length > 0);
});

test('retentionHoursOf reads through a volatile reference and clamps the range', () => {
  assert.equal(retentionHoursOf({ retentionHours: { get: () => 336 } }), 336);
  assert.equal(retentionHoursOf({ retentionHours: 0 }), 0);
  assert.equal(retentionHoursOf({ retentionHours: 1.5 }), 1.5);
  // 900 hours is 37.5 days: inside the 90-day range, no longer clamped.
  assert.equal(retentionHoursOf({ retentionHours: 900 }), 900);
  assert.equal(retentionHoursOf({ retentionHours: 3000 }), 2160);
  assert.equal(retentionHoursOf({ retentionHours: -4 }), DEFAULT_RETENTION_HOURS);
  assert.equal(retentionHoursOf({ retentionHours: 'nope' }), DEFAULT_RETENTION_HOURS);
  assert.equal(retentionHoursOf({}), DEFAULT_RETENTION_HOURS);
});

test('normalizeConfig unwraps a live reference', () => {
  assert.equal(normalizeConfig({ retentionHours: { get: () => 14 * 24 } }).retentionHours, 336);
});

test('the settings card edits days and stores hours', () => {
  const section = settingsSectionFor();
  assert.equal(section.ns, DEFAULT_SETTINGS_NS);
  assert.deepEqual(section.page, {
    id: 'workspace-sidebar',
    title: 'Workspace sidebar',
    descriptions: { zh: '工作区侧栏' },
  });
  assert.equal(section.fields.length, 1);
  const [field] = section.fields;
  assert.deepEqual(field.path, ['retentionHours']);
  assert.equal(field.kind, 'number');

  assert.equal(field.format(168), '7');
  assert.equal(field.format(36), '1.5');
  assert.equal(field.format(0), '0');
  assert.equal(field.format(900), '37.5');
  assert.equal(field.format(undefined), '');

  assert.deepEqual(field.parse('7'), { kind: 'set', value: 168 });
  assert.deepEqual(field.parse(' 1.5 '), { kind: 'set', value: 36 });
  assert.deepEqual(field.parse('0'), { kind: 'set', value: 0 });
  assert.deepEqual(field.parse('30'), { kind: 'set', value: 720 });
  assert.deepEqual(field.parse('90'), { kind: 'set', value: 2160 });
  assert.deepEqual(field.parse(''), { kind: 'clear' });
  assert.deepEqual(field.parse('   '), { kind: 'clear' });
  assert.equal(field.parse('90.5'), undefined);
  assert.equal(field.parse('-1'), undefined);
  assert.equal(field.parse('seven'), undefined);
  assert.equal(field.parse('Infinity'), undefined);
});

test('the settings namespace follows the profile entry id', () => {
  assert.equal(
    settingsNamespaceOf({ fiber: { entry: { options: { id: 'ws-sidebar' } } } }),
    'ws-sidebar',
  );
  // Absent, malformed or throwing hosts fall back to the shipped row id.
  assert.equal(settingsNamespaceOf({}), DEFAULT_SETTINGS_NS);
  assert.equal(settingsNamespaceOf({ fiber: { entry: { options: { id: 'Bad Id' } } } }), DEFAULT_SETTINGS_NS);
  assert.equal(settingsNamespaceOf({ fiber: { entry: { options: { id: '' } } } }), DEFAULT_SETTINGS_NS);
});
