/**
 * Workspace sidebar — a lightweight right-side panel listing the conversations
 * that are running now, finished unread, or finished recently enough to stay in
 * reach (seven days idle by default), grouped by project.
 *
 * Design notes that explain the shape of this file:
 *
 * - A plugin panel gets no channel, so it cannot call `channel.resumeTo` or
 *   `channel.switchWorkspace` directly. Clicking a row (or a workspace's `+`)
 *   therefore drops a one-shot target in a queue and opens a registered scene,
 *   whose props *do* carry the live channel; the scene performs the resume or
 *   the new-session handoff and closes. That transition card is the only
 *   public-API path to a session switch in dsh-tui 0.17.0.
 * - Everything is feature-detected and fail-open: a missing `agents`,
 *   `tuiPanels`, `tuiScenes`, `tuiWorkspaces`, `tuiPluginHost` or `commands`
 *   degrades that capability instead of failing the activation.
 * - The package ships a `dsh-plugin.json`, so the host admits this activation
 *   and prefixes the panel with the manifest id (`workspace-sidebar:inbox`).
 *   Without that manifest the id would be an anonymous `session:actN:inbox`,
 *   which the settings picker refuses to persist (it has no durable identity).
 *   The id is still re-resolved from `panels.list()` on every activation
 *   instead of being assumed.
 */

import Schema from '@deepseek-ai/schemastery';
import { createClipboard } from './copy.js';
import { readAttachedSessionId } from './current.js';
import { JUMP_SCENE_ID, createJumpQueue, createJumpScene } from './jump.js';
import { MAX_RETENTION_MS } from './model.js';
import { createPanel } from './panel.js';
import { createQuestionRelay } from './questions.js';
import { DEFAULT_STATE_FILE, createStore } from './store.js';
import { createTracker } from './tracker.js';
import { SETTINGS_COPY, formatDays, messagesFor, resolveLang } from './strings.js';

export const name = 'workspace-sidebar';
export const PANEL_SUB_ID = 'inbox';
export const PANEL_ICON = '▣';
export const PANEL_ORDER = 10;
export const DEFAULT_SHORTCUT = 'alt+w';
/** Finished conversations linger this long after their last activity. */
export const DEFAULT_RETENTION_HOURS = 7 * 24;
/** A quarter is plenty; the state file's 300-row cap bounds memory long before that. */
const MAX_RETENTION_HOURS = MAX_RETENTION_MS / (60 * 60 * 1000);
const HOUR_MS = 60 * 60 * 1000;
/**
 * The profile-entry id the bundle patch ships. `/settings` addresses a plugin
 * by its entry id; the activation fiber exposes the live value and this is the
 * fallback for hosts/tests that have no loader entry.
 */
export const DEFAULT_SETTINGS_NS = 'workspace-sidebar';

/**
 * Cordis contract: the host validates and defaults a row's `config` against
 * this schema before `apply` runs. The defaults mirror {@link normalizeConfig};
 * range handling stays there so a hand-written value outside the documented
 * window is still tolerated instead of failing activation.
 */
export const Config = Schema.object({
  lang: Schema.union(['auto', 'zh', 'en']).default('auto'),
  stateFile: Schema.string().default(DEFAULT_STATE_FILE),
  shortcut: Schema.string().default(DEFAULT_SHORTCUT),
  // Volatile so `/settings` can retune the window without remounting the
  // plugin. The loader validates the new value, commits it into this running
  // reference and emits `loader/volatile-update`; `apply` re-reads it there.
  retentionHours: Schema.number().default(DEFAULT_RETENTION_HOURS).volatile(),
  relayQuestions: Schema.boolean().default(true),
});

/**
 * @param {unknown} error
 * @returns {string}
 */
function messageOf(error) {
  return error instanceof Error ? error.message : String(error ?? '');
}

/**
 * Unwrap a Cordis volatile config reference. Plain values pass through, so
 * hand-written configs and tests behave exactly as before.
 * @param {unknown} value
 * @returns {unknown}
 */
export function configValue(value) {
  return value !== null && typeof value === 'object' && typeof value.get === 'function'
    ? value.get()
    : value;
}

/**
 * The inbox window in hours, read through a volatile reference when present.
 * `0` is meaningful (drop a conversation as soon as it is read); fractions are
 * accepted so the window can be exercised by hand.
 * @param {unknown} config
 * @returns {number}
 */
export function retentionHoursOf(config) {
  const source = config && typeof config === 'object' ? config : {};
  const raw = configValue(source.retentionHours);
  const hours = Number(raw);
  return raw === undefined || raw === null || !Number.isFinite(hours) || hours < 0
    ? DEFAULT_RETENTION_HOURS
    : Math.min(hours, MAX_RETENTION_HOURS);
}

/**
 * @param {{lang?: unknown, stateFile?: unknown, shortcut?: unknown, retentionHours?: unknown, relayQuestions?: unknown}} [config]
 */
export function normalizeConfig(config) {
  const source = config && typeof config === 'object' ? config : {};
  const lang = source.lang === 'zh' || source.lang === 'en' ? source.lang : 'auto';
  const stateFile = typeof source.stateFile === 'string' && source.stateFile.trim() !== ''
    ? source.stateFile.trim()
    : DEFAULT_STATE_FILE;
  const shortcut = typeof source.shortcut === 'string' ? source.shortcut.trim() : DEFAULT_SHORTCUT;
  const retentionHours = retentionHoursOf(source);
  // On by default: a background ask currently fails with NO_PROVIDER, and the
  // parking half of the relay is inert as soon as another answerer claims the
  // request. An explicit `false` is the escape hatch for a host that handles
  // background questions natively; the waiting-dot observation of a foreground
  // ask never parks anything, so it stays on either way.
  const relayQuestions = source.relayQuestions !== false;
  return { lang, stateFile, shortcut, retentionHours, relayQuestions };
}

/**
 * The profile-entry id that owns this activation's settings namespace.
 * `/settings` addresses a plugin by that id; the loader exposes it on the
 * activation fiber, so a renamed row keeps working. Falls back to the id the
 * shipped bundle patch uses.
 * @param {any} ctx
 * @returns {string}
 */
export function settingsNamespaceOf(ctx) {
  try {
    const id = ctx?.fiber?.entry?.options?.id;
    return typeof id === 'string' && /^[a-z][a-z0-9_-]*$/u.test(id) ? id : DEFAULT_SETTINGS_NS;
  } catch {
    return DEFAULT_SETTINGS_NS;
  }
}

/**
 * Render stored hours as the days draft `/settings` edits.
 * @param {unknown} value hours
 * @returns {string}
 */
function daysDraftOf(value) {
  const hours = Number(value);
  if (!Number.isFinite(hours) || hours < 0) return '';
  return formatDays(hours / 24);
}

/**
 * Parse a days draft back to stored hours. An empty draft clears the user
 * override; anything outside 0-90 days (or not a number) is rejected, which
 * makes the settings screen block the save instead of writing junk.
 * @param {string} text
 * @returns {{kind: 'set', value: number} | {kind: 'clear'} | undefined}
 */
function daysDraftToHours(text) {
  const draft = String(text ?? '').trim();
  if (draft === '') return { kind: 'clear' };
  const days = Number(draft);
  if (!Number.isFinite(days) || days < 0 || days > MAX_RETENTION_HOURS / 24) return undefined;
  // Trim float noise from values like 0.1 * 24; hours stay fractional.
  return { kind: 'set', value: Math.round(days * 24 * 1000) / 1000 };
}

/**
 * The declarative `/settings` card for the inbox window.
 *
 * The TUI owns rendering and saving; this only says which field is editable.
 * The field edits the existing `retentionHours` config key in days, so a
 * hand-written value and the form describe the same setting.
 * @param {string} [ns] profile-entry id that owns the namespace
 * @returns {{ns: string, title: string, descriptions: {zh: string}, fields: any[]}}
 */
export function settingsSectionFor(ns = DEFAULT_SETTINGS_NS) {
  return {
    ns,
    title: SETTINGS_COPY.title,
    descriptions: { zh: SETTINGS_COPY.titleZh },
    // The default page is long and the host's own side-panel section owns the
    // "侧栏" group; a dedicated tab keeps this card one Tab away instead of
    // below the fold or inside a group the plugin cannot join.
    page: {
      id: 'workspace-sidebar',
      title: SETTINGS_COPY.title,
      descriptions: { zh: SETTINGS_COPY.titleZh },
    },
    fields: [
      {
        path: ['retentionHours'],
        label: SETTINGS_COPY.daysLabel,
        descriptions: { zh: SETTINGS_COPY.daysLabelZh },
        hint: SETTINGS_COPY.daysHint,
        hintDescriptions: { zh: SETTINGS_COPY.daysHintZh },
        kind: 'number',
        placeholder: SETTINGS_COPY.daysPlaceholder,
        format: daysDraftOf,
        parse: daysDraftToHours,
      },
    ],
  };
}

/**
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @param {{lang?: 'zh' | 'en' | 'auto', stateFile?: string, shortcut?: string, retentionHours?: number | {get(): number}, relayQuestions?: boolean}} [config]
 */
export function apply(ctx, config = {}) {
  const logger = ctx?.logger;
  const warn = (message, error) => {
    try {
      const tail = error === undefined ? '' : `: ${messageOf(error)}`;
      logger?.warn?.(`workspace-sidebar: ${message}${tail}`);
    } catch {
      // Logging must never break activation.
    }
  };

  try {
    const settings = normalizeConfig(config);
    const copy = messagesFor(resolveLang(settings.lang));
    const store = createStore({ file: settings.stateFile, logger });
    const tracker = createTracker({
      ctx,
      store,
      logger,
      retentionMs: settings.retentionHours * HOUR_MS,
      probe: () => readAttachedSessionId(),
    });

    /**
     * Retune the window from the live config reference. A volatile save made in
     * `/settings` updates the reference in place and emits the loader event;
     * the panel's empty-state hint reads `settings.retentionHours`, so the two
     * stay in step without remounting the activation.
     */
    function syncRetention() {
      const hours = retentionHoursOf(config);
      if (hours === settings.retentionHours) return;
      settings.retentionHours = hours;
      tracker.setRetentionMs(hours * HOUR_MS);
    }
    if (typeof ctx?.on === 'function') {
      try {
        ctx.on('loader/volatile-update', syncRetention);
      } catch (error) {
        warn('watching for live config updates failed', error);
      }
    }

    const queue = createJumpQueue();
    let sceneReady = false;
    let panelsService;
    let panelId = '';
    const jump = { sceneId: JUMP_SCENE_ID, queue, sceneReady: () => sceneReady };

    // The copy icon writes through dsh-tui's own clipboard helper (see
    // copy.js). The writer is created once per activation and loads the host
    // module lazily on the first click, so a panel nobody copies from never
    // pulls host internals into the plugin.
    const clipboard = createClipboard();

    // The panel toast has no timeout knob (the host fixes it at four seconds),
    // while the confirmation should last the three seconds the feature
    // promises. `tuiToast` is the public service that takes one; when it is
    // missing the panel falls back to `host.toast`.
    let toasts;
    try {
      toasts = ctx?.get?.('tuiToast', false);
    } catch {
      toasts = undefined;
    }
    /**
     * @param {string} text
     * @param {{timeoutMs?: number, color?: string}} [options]
     * @returns {boolean} whether a host sink accepted the toast
     */
    function notify(text, options) {
      if (!toasts || typeof toasts.show !== 'function') return false;
      try {
        return toasts.show(text, options) === true;
      } catch (error) {
        warn('showing a toast failed', error);
        return false;
      }
    }

    tracker.attach();
    void tracker.load();

    // The relay is always attached. Its observation half paints the waiting dot
    // for a question some other answerer is showing right now — including the
    // attached session, whose asks dsh-tui claims itself — and never takes the
    // ask away from anyone. Its parking half is what `relayQuestions` gates: a
    // background ask has no answerer in dsh-tui 0.17.0, so that half parks it
    // instead of letting the turn fail and re-delivers it only when the inbox
    // jump opens that session. Both halves yield to the host on every request,
    // so the official fix makes parking inert without a code change.
    let relay;
    try {
      relay = createQuestionRelay({
        ctx,
        tracker,
        probe: () => readAttachedSessionId(),
        logger,
        parkQuestions: settings.relayQuestions,
      });
      relay.attach();
    } catch (error) {
      try {
        relay?.dispose();
      } catch {
        // A partially attached relay is still best-effort.
      }
      relay = undefined;
      warn('registering the question relay failed', error);
    }

    if (typeof ctx?.effect === 'function') {
      try {
        ctx.effect(() => () => {
          try {
            relay?.dispose();
          } catch {
            // Disposal is best-effort.
          }
          tracker.dispose();
          void store.close().catch(() => {});
        }, 'workspace-sidebar lifecycle');
      } catch (error) {
        warn('registering the lifecycle effect failed', error);
      }
    }

    function openPanel() {
      if (panelId === '' || !panelsService || typeof panelsService.open !== 'function') return false;
      try {
        return panelsService.open(panelId) === true;
      } catch (error) {
        warn('opening the panel failed', error);
        return false;
      }
    }

    /**
     * Every panel id the host currently holds ('' on a broken list call).
     *
     * @param {any} panels
     * @returns {string[]}
     */
    function listPanelIds(panels) {
      try {
        const list = panels.list();
        if (!Array.isArray(list)) return [];
        return list
          .map(entry => (entry && typeof entry.id === 'string' ? entry.id : ''))
          .filter(id => id !== '');
      } catch (error) {
        warn('panels.list() failed', error);
        return [];
      }
    }

    /**
     * The final id of this plugin's panel. Prefers an admitted address: while a
     * replacement registration is in flight the registry briefly holds the
     * anonymous `session:actN:inbox` next to the persistent
     * `workspace-sidebar:inbox`.
     *
     * @param {any} panels
     * @returns {string} the host-assigned id, or '' when it cannot be resolved
     */
    function resolvePanelId(panels) {
      const mine = listPanelIds(panels).filter(id => id.endsWith(`:${PANEL_SUB_ID}`));
      return mine.find(id => !id.startsWith('session:')) ?? mine[0] ?? '';
    }

    /**
     * @param {any} ready
     */
    function mountScene(ready) {
      let scenes;
      try {
        scenes = ready.get('tuiScenes', false);
      } catch (error) {
        warn('tuiScenes is unavailable', error);
        return;
      }
      if (!scenes || typeof scenes.register !== 'function') {
        warn('tuiScenes is unavailable; sidebar actions are disabled');
        return;
      }
      const Scene = createJumpScene({
        queue,
        tracker,
        config: settings,
        // A background question is released only after this scene has actually
        // adopted the session; the relay itself never forwards on its own.
        deliverQuestion: id => relay?.deliver(id),
      });
      let dispose;
      try {
        dispose = scenes.register({ id: JUMP_SCENE_ID, title: copy.sceneTitle, component: Scene }, ready);
      } catch (error) {
        warn('the jump scene was rejected', error);
        return;
      }
      if (typeof dispose !== 'function') {
        warn('the jump scene was rejected (duplicate id?)');
        return;
      }
      sceneReady = true;
      if (typeof ready.effect === 'function') {
        try {
          ready.effect(() => () => {
            sceneReady = false;
            try {
              dispose();
            } catch {
              // Disposal is best-effort.
            }
          }, 'workspace-sidebar jump scene');
        } catch (error) {
          warn('registering the scene lifecycle effect failed', error);
        }
      }
    }

    /**
     * @param {any} ready
     */
    function mountCommand(ready) {
      const definition = {
        name: 'ws',
        description: copy.commandDescription,
        handler: () => {
          if (!openPanel()) return { kind: 'error', text: copy.panelUnavailable };
          return { kind: 'success' };
        },
      };
      let host;
      try {
        host = ready.get('tuiPluginHost', false);
      } catch {
        host = undefined;
      }
      if (host && typeof host.registerCommand === 'function') {
        try {
          const dispose = host.registerCommand(ready, definition);
          if (typeof dispose === 'function' && typeof ready.effect === 'function') {
            ready.effect(() => dispose, 'workspace-sidebar command');
          }
          return;
        } catch (error) {
          // The host refuses the mediated surface when the manifest does not
          // declare this command, or when an older host gives the activation no
          // Component identity. The commands service is a public Cordis service
          // and still accepts an unattributed global definition (C-070).
          warn('mediated command registration was refused; falling back', error);
        }
      }
      let commands;
      try {
        commands = ready.get('commands', false);
      } catch {
        commands = undefined;
      }
      if (!commands || typeof commands.register !== 'function') {
        warn('neither tuiPluginHost nor commands is available; /ws is disabled');
        return;
      }
      try {
        const dispose = commands.register(definition);
        if (typeof dispose === 'function' && typeof ready.effect === 'function') {
          ready.effect(() => dispose, 'workspace-sidebar command');
        }
      } catch (error) {
        warn('/ws registration failed', error);
      }
    }

    /**
     * @param {any} ready
     */
    function mountShortcut(ready) {
      const shortcut = settings.shortcut;
      if (shortcut === '' || shortcut === 'off' || shortcut === 'none') return;
      let shortcuts;
      try {
        shortcuts = ready.get('tuiShortcuts', false);
      } catch {
        shortcuts = undefined;
      }
      if (!shortcuts || typeof shortcuts.register !== 'function') return;
      try {
        const dispose = shortcuts.register(shortcut, {
          description: copy.shortcutDescription,
          handler: () => {
            openPanel();
          },
        }, ready);
        if (typeof dispose === 'function' && typeof ready.effect === 'function') {
          ready.effect(() => dispose, 'workspace-sidebar shortcut');
        }
      } catch (error) {
        warn(`shortcut "${shortcut}" was refused`, error);
      }
    }

    /**
     * Mount the panel and its transition scene from ONE injected context.
     *
     * Ownership in dsh-tui is attributed to the *calling activation context*.
     * `host.openScene()` checks the scene's owner against the panel's owner, so
     * a panel registered from one `ctx.inject` callback cannot open a scene
     * registered from a sibling callback: they are different fibers and the
     * host refuses with "belongs to another activation". Both registrations
     * therefore share this `ready` (the same fiber), which is what makes the
     * panel's click-to-jump work at all.
     *
     * @param {any} ready
     */
    function mountHost(ready) {
      let panels;
      try {
        panels = ready.get('tuiPanels', false);
      } catch (error) {
        warn('tuiPanels is unavailable', error);
      }
      let scenes;
      try {
        scenes = ready.get('tuiScenes', false);
      } catch (error) {
        warn('tuiScenes is unavailable', error);
      }

      if (!panels || typeof panels.register !== 'function') {
        warn('tuiPanels is unavailable; the sidebar panel is disabled');
        return;
      }
      if (!mountPanel(ready, panels)) return;

      if (scenes && typeof scenes.register === 'function') mountScene(ready);
      else warn('tuiScenes is unavailable; sidebar actions are disabled');

      if (typeof ready.inject === 'function') {
        ready.inject(['tuiPluginHost'], mountCommand);
        ready.inject(['tuiShortcuts'], mountShortcut);
      } else {
        mountCommand(ready);
        mountShortcut(ready);
      }
    }

    /**
     * Register the `/settings` card. This is optional infrastructure: a host
     * without the settings seam (or a rejected registration) loses the form,
     * not the sidebar, and the config file keeps working either way.
     *
     * @param {any} ready
     */
    function mountSettings(ready) {
      let sections;
      try {
        sections = ready.get('tuiSettingsSections', false);
      } catch (error) {
        warn('tuiSettingsSections is unavailable', error);
        return;
      }
      if (!sections || typeof sections.register !== 'function') {
        // The host does not expose the settings seam (older build or a test
        // harness). That is not an error: the config file still works.
        return;
      }
      let dispose;
      try {
        dispose = sections.register(settingsSectionFor(settingsNamespaceOf(ctx)));
      } catch (error) {
        warn('the settings section was rejected', error);
        return;
      }
      if (typeof dispose === 'function' && typeof ready.effect === 'function') {
        try {
          ready.effect(() => dispose, 'workspace-sidebar settings');
        } catch (error) {
          warn('registering the settings lifecycle effect failed', error);
        }
      }
    }

    /**
     * The host namespaces a plugin panel with the *admitted* component id
     * (`workspace-sidebar:inbox`). Admission binds that identity a moment
     * after `apply`, while this plugin registers its panel in the same tick —
     * so the first id it gets is the anonymous, session-scoped
     * `session:actN:inbox`, which `/settings` refuses to remember and no
     * `sidePanel.panels` value can name.
     *
     * Re-register on an escalating ladder until the persistent id arrives
     * (measured: a re-registration ~2s after boot already yields it). The
     * disposer installed on `ready.effect` reads `dispose` at teardown time,
     * so swapping the registration keeps teardown correct.
     *
     * @param {any} ready
     * @param {() => boolean} swap re-registers the panel; true once the admitted id is in use
     */
    function upgradePanelId(ready, swap) {
      if (typeof swap !== 'function' || !panelId.startsWith('session:')) return;
      const delays = [1000, 2000, 4000, 8000];
      let stopped = false;
      if (typeof ready.effect === 'function') {
        try {
          // `effect` runs the callback now and takes its *return value* as the
          // teardown, so the flag must be wrapped once more.
          ready.effect(() => () => {
            stopped = true;
          }, 'workspace-sidebar panel id upgrade');
        } catch (error) {
          warn('binding the panel id upgrade to the activation failed', error);
        }
      }
      const step = index => {
        if (stopped || !panelId.startsWith('session:')) return;
        const delay = delays[index];
        if (delay === undefined) return;
        const timer = setTimeout(() => {
          if (stopped || !panelId.startsWith('session:')) return;
          try {
            swap();
          } catch (error) {
            warn('re-registering the panel for a persistent id failed', error);
          }
          step(index + 1);
        }, delay);
        // A pending upgrade must never keep the process alive on its own: the
        // panel is already usable under the anonymous id.
        if (typeof timer?.unref === 'function') timer.unref();
      };
      step(0);
    }

    /**
     * @param {any} ready
     * @param {any} panels
     */
    function mountPanel(ready, panels) {
      const Panel = createPanel({
        tracker,
        config: settings,
        jump,
        copy: path => clipboard.copy(path),
        notify,
      });
      let dispose;
      try {
        dispose = panels.register({
          apiVersion: 1,
          id: PANEL_SUB_ID,
          title: copy.title,
          icon: PANEL_ICON,
          order: PANEL_ORDER,
          component: Panel,
        }, ready);
      } catch (error) {
        warn('the sidebar panel was rejected', error);
        return false;
      }
      if (typeof dispose !== 'function') {
        warn('the host rejected the sidebar panel (duplicate id or budget)');
        return false;
      }
      if (typeof ready.effect === 'function') {
        try {
          ready.effect(() => dispose, 'workspace-sidebar panel');
        } catch (error) {
          warn('registering the panel lifecycle effect failed', error);
        }
      }

      panelsService = panels;
      panelId = resolvePanelId(panels);
      if (panelId === '') {
        warn('could not resolve the final panel id; the badge and /ws stay off');
      } else {
        tracker.setPanelHandle(panels, panelId);
      }
      upgradePanelId(ready, () => {
        const before = new Set(listPanelIds(panels));
        const next = panels.register({
          apiVersion: 1,
          id: PANEL_SUB_ID,
          title: copy.title,
          icon: PANEL_ICON,
          order: PANEL_ORDER,
          component: Panel,
        }, ready);
        if (typeof next !== 'function') return false;
        const previous = dispose;
        dispose = next;
        // Name the address *this* registration got: scanning for "the" inbox
        // would also match the anonymous panel still parked in the registry.
        const registered = listPanelIds(panels).find(id => id.endsWith(`:${PANEL_SUB_ID}`) && !before.has(id)) ?? '';
        if (registered === '') {
          next();
          dispose = previous;
          return false;
        }
        panelId = registered;
        tracker.setPanelHandle(panels, panelId);
        if (typeof previous === 'function') previous();
        return !panelId.startsWith('session:');
      });
      return true;
    }

    if (typeof ctx?.inject === 'function') {
      // One injection for both: see mountHost() for the ownership reason.
      ctx.inject(['tuiPanels', 'tuiScenes'], mountHost);
      // Settings carry no ownership relationship with the panel, so their own
      // injected context is safe (and is the documented seam).
      ctx.inject(['tuiSettingsSections'], mountSettings);
    } else {
      mountHost(ctx);
      mountSettings(ctx);
    }
  } catch (error) {
    warn('activation failed', error);
  }
}
