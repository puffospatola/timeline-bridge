/**
 * Timeline Bridge interface: upload, analysis, format choice, preview,
 * validation, copy and download. Everything happens in the browser.
 */
import {
  type CustomSchema,
  type CustomValidationResult,
  type ExportFormatId,
  type ExportResult,
  type Issue,
  type LoadedProject,
  type SequenceModel,
  type ValidationMessage,
  type ValidationReport,
  ConversionError,
  clipCount,
  convert,
  exporters,
  loadProjectFile,
  schemaKindFromFileName,
  validateOutput,
  validateWithCustomSchema,
} from '../core';
import { MAX_INPUT_BYTES } from '../core/detect';
import { frameRateLabel, framesToTimecode, ticksToFrames } from '../core/time';
import { $, formatBytes, formatMs, h, mount, nextFrame, plural } from './dom';
import { icons } from './icons';
import { renderTimeline } from './timeline';
import { wallpaper } from './wallpaper';
import { XmlViewer } from './xmlViewer';

// ───────────────────────────── State ─────────────────────────────

type CustomState = { status: 'pending' } | { status: 'done'; result: CustomValidationResult } | { status: 'error'; message: string };

interface AppState {
  fileName?: string;
  fileSize?: number;
  loaded?: LoadedProject;
  format: ExportFormatId;
  selected: string[];
  focused?: string;
  rules: { from: string; to: string }[];
  result?: ExportResult;
  exportError?: unknown;
  report?: ValidationReport;
  customSchema?: CustomSchema;
  custom?: CustomState;
}

const FORMAT_KEY = 'timeline-bridge.format';

/** Tabs of the results sheet. */
type View = 'timeline' | 'xml' | 'checks';
const VIEWS: { id: View; label: string }[] = [
  { id: 'timeline', label: 'Timeline' },
  { id: 'xml', label: 'XML' },
  { id: 'checks', label: 'Checks' },
];

const ERROR_TITLES: Record<string, string> = {
  EMPTY_FILE: 'The file is empty',
  FILE_TOO_LARGE: 'File too large',
  CORRUPT_GZIP: 'Damaged project',
  NOT_XML: 'Unrecognized format',
  XML_MALFORMED: 'Damaged project XML',
  NOT_PREMIERE: 'Not a Premiere Pro project',
  UNSUPPORTED_AFTER_EFFECTS: 'After Effects projects are not supported',
  UNSUPPORTED_ZIP: 'ZIP archives are not supported',
  ALREADY_FCPXML: 'Already an FCPXML file',
  ALREADY_XMEML: 'Already an XMEML file',
  UNSUPPORTED_BINARY: 'Incompatible file',
  NO_SEQUENCES: 'No sequences in the project',
  PROJECT_STRUCTURE: 'Invalid project structure',
  SEQUENCE_NOT_FOUND: 'No sequence selected',
  EXPORT_FAILED: 'Conversion failed',
};

export class App {
  private state: AppState;
  private readonly main: HTMLElement;
  private readonly fileInput: HTMLInputElement;
  private readonly schemaInput: HTMLInputElement;
  private readonly live: HTMLElement;
  private viewer?: XmlViewer;
  private remapTimer = 0;
  private searchMatches: number[] = [];
  private searchIndex = -1;
  private loadToken = 0;
  private view: View = 'timeline';

  constructor(root: HTMLElement) {
    const saved = localStorage.getItem(FORMAT_KEY);
    this.state = { format: saved === 'xmeml' || saved === 'fcpxml' ? saved : 'xmeml', selected: [], rules: [] };
    this.main = $('#main', root);
    this.live = $('#live', root);
    this.fileInput = h('input', { type: 'file', accept: '.prproj,.xml,application/xml,application/gzip,application/octet-stream', hidden: true });
    this.fileInput.addEventListener('change', () => {
      const file = this.fileInput.files?.[0];
      this.fileInput.value = '';
      if (file) void this.loadFile(file);
    });
    this.schemaInput = h('input', { type: 'file', accept: '.xsd,.dtd,.rng,.xml,.txt', hidden: true });
    this.schemaInput.addEventListener('change', () => {
      const file = this.schemaInput.files?.[0];
      this.schemaInput.value = '';
      if (file) void this.loadSchema(file);
    });
    document.body.append(this.fileInput, this.schemaInput);
    $('#wallpaper', root).innerHTML = wallpaper();
    this.installAbout();
    this.installGlobalDrop();
    this.installShortcuts();
    this.renderLanding();
  }

  // ───────────────────────────── Loading ─────────────────────────────

  openPicker(): void {
    this.fileInput.click();
  }

  async loadFile(file: File): Promise<void> {
    if (file.size > MAX_INPUT_BYTES) {
      this.renderLanding(new ConversionError('FILE_TOO_LARGE', `The file is ${formatBytes(file.size)}: the limit is 1 GB.`, 'Split the project into smaller parts.'));
      return;
    }
    await this.loadBytes(file.name, file.size, () => file.arrayBuffer());
  }

  async loadSample(): Promise<void> {
    await this.loadBytes('Sample project.prproj', 0, async () => {
      const res = await fetch(new URL('sample/sample-project.prproj', document.baseURI));
      if (!res.ok) throw new Error(`Could not read the sample project (${res.status}).`);
      return res.arrayBuffer();
    });
  }

  private async loadBytes(fileName: string, size: number, read: () => Promise<ArrayBuffer>): Promise<void> {
    const token = ++this.loadToken;
    this.renderLoading(fileName);
    await nextFrame();
    try {
      const buffer = await read();
      const loaded = await loadProjectFile(fileName, new Uint8Array(buffer));
      if (token !== this.loadToken) return;
      const project = loaded.project;
      const best = [...project.sequences].sort((a, b) => clipCount(b) - clipCount(a))[0];
      this.state = {
        ...this.state,
        fileName,
        fileSize: size || buffer.byteLength,
        loaded,
        selected: [best.id],
        focused: best.id,
        result: undefined,
        exportError: undefined,
        report: undefined,
        custom: this.state.customSchema ? { status: 'pending' } : undefined,
      };
      this.renderWorkspace();
      this.announce(`${fileName} analyzed: ${plural(project.sequences.length, 'sequence', 'sequences')}.`);
      await this.runConversion();
    } catch (e) {
      if (token !== this.loadToken) return;
      if (!(e instanceof ConversionError)) console.error(e);
      this.state.loaded = undefined;
      this.renderLanding(e, fileName);
    }
  }

  private async loadSchema(file: File): Promise<void> {
    const text = await file.text();
    const kind = schemaKindFromFileName(file.name, text);
    if (!kind) {
      this.state.custom = { status: 'error', message: `"${file.name}" does not look like an XSD, DTD or RelaxNG schema.` };
      this.state.customSchema = undefined;
      this.updateValidation();
      return;
    }
    this.state.customSchema = { fileName: file.name, text, kind };
    await this.runCustomValidation();
  }

  // ──────────────────────────── Conversion ────────────────────────────

  private async runConversion(): Promise<void> {
    const { loaded, format, selected, rules } = this.state;
    if (!loaded) return;
    const ordered = loaded.project.sequences.filter((s) => selected.includes(s.id)).map((s) => s.id);
    try {
      const result = convert(loaded.project, format, {
        sequenceIds: ordered,
        pathMapping: rules.filter((r) => r.from.trim()).map((r) => ({ from: r.from.trim(), to: r.to.trim() })),
      });
      const report = validateOutput(result.xml, format);
      this.state.result = result;
      this.state.report = report;
      this.state.exportError = undefined;
    } catch (e) {
      if (!(e instanceof ConversionError) || e.code === 'EXPORT_FAILED') console.error(e);
      this.state.result = undefined;
      this.state.report = undefined;
      this.state.exportError = e;
    }
    this.updateOutput();
    if (this.state.result && this.state.customSchema) await this.runCustomValidation();
  }

  private async runCustomValidation(): Promise<void> {
    const { result, customSchema } = this.state;
    if (!customSchema) return;
    if (!result) {
      this.updateValidation();
      return;
    }
    this.state.custom = { status: 'pending' };
    this.updateValidation();
    const xml = result.xml;
    try {
      const outcome = await validateWithCustomSchema(xml, customSchema);
      if (this.state.result?.xml !== xml || this.state.customSchema !== customSchema) return;
      this.state.custom = { status: 'done', result: outcome };
    } catch (e) {
      this.state.custom = { status: 'error', message: e instanceof Error ? e.message : String(e) };
    }
    this.updateValidation();
  }

  // ─────────────────────────── Landing screen ──────────────────────────

  private renderLanding(error?: unknown, fileName?: string): void {
    this.viewer = undefined;
    document.body.dataset.view = 'landing';
    mount(
      this.main,
      h(
        'section',
        { class: 'panel panel-start' },
        h('h1', {}, 'Convert your Premiere project'),
        error ? this.errorCard(error, fileName) : null,
        this.dropzone(),
        h('section', { class: 'card', id: 'card-format' }),
        h(
          'div',
          { class: 'panel-foot' },
          h('button', { class: 'btn btn-quiet', type: 'button', onclick: () => void this.loadSample() }, 'Try a sample project'),
          h('p', { class: 'private' }, h('span', { html: icons.shield }), 'Your file stays on this computer'),
        ),
      ),
    );
    this.renderFormatCard();
  }

  private dropzone(): HTMLElement {
    return h(
      'button',
      {
        class: 'add',
        type: 'button',
        'aria-label': 'Add a Premiere Pro project: drop the file anywhere on the page or press Enter to choose it',
        onclick: () => this.openPicker(),
      },
      h('span', { class: 'add-plus', html: icons.plus }),
      h('span', { class: 'add-text' }, h('span', { class: 'add-title' }, 'Add a .prproj file'), h('span', { class: 'add-sub' }, 'or drop it anywhere')),
    );
  }

  private renderLoading(fileName: string): void {
    document.body.dataset.view = 'loading';
    mount(
      this.main,
      h(
        'section',
        { class: 'panel panel-start panel-loading', 'aria-busy': 'true' },
        h('div', { class: 'ring', html: '<svg viewBox="0 0 120 120" fill="none" aria-hidden="true"><circle cx="60" cy="60" r="52"/><circle class="ring-arc" cx="60" cy="60" r="52"/></svg>' }),
        h('h1', {}, 'Reading your project'),
        h('p', { class: 'loading-file' }, fileName),
      ),
    );
    this.announce(`Analyzing ${fileName}.`);
  }

  private errorCard(error: unknown, fileName?: string): HTMLElement {
    const isConv = error instanceof ConversionError;
    const title = isConv ? (ERROR_TITLES[error.code] ?? 'Error') : 'Unexpected error';
    const message = error instanceof Error ? error.message : String(error);
    return h(
      'div',
      { class: 'error-card', role: 'alert' },
      h('span', { class: 'error-icon', html: icons.alert }),
      h(
        'div',
        {},
        h('h2', {}, title),
        fileName ? h('p', { class: 'error-file' }, fileName) : null,
        h('p', {}, message),
        isConv && error.hint ? h('p', { class: 'error-hint' }, error.hint) : null,
        isConv ? h('code', { class: 'error-code' }, error.code) : null,
      ),
    );
  }

  // ──────────────────────────── Workspace ─────────────────────────────

  private renderWorkspace(): void {
    const { loaded, fileName, fileSize } = this.state;
    if (!loaded) return;
    document.body.dataset.view = 'workspace';
    const version = loaded.project.modifiedWith ?? loaded.project.createdWith;
    this.viewer = new XmlViewer();

    mount(
      this.main,
      h(
        'div',
        { class: 'workspace' },
        h(
          'section',
          { class: 'panel panel-project', 'aria-label': 'Project and conversion options' },
          h(
            'header',
            { class: 'project' },
            h('h1', { title: fileName }, fileName ?? ''),
            h('p', { class: 'project-meta' }, `${formatBytes(fileSize ?? 0)}${version ? `, Premiere ${version.replace(/ \(.*$/, '')}` : ''}`),
            h('button', { class: 'round project-change', type: 'button', onclick: () => this.openPicker(), title: 'Open another project (⌘O / Ctrl+O)', 'aria-label': 'Open another project', html: icons.swap }),
          ),
          h(
            'div',
            { class: 'panel-scroll' },
            h('section', { class: 'card', id: 'card-sequences' }),
            h('section', { class: 'card', id: 'card-format' }),
            h('section', { class: 'card card-fold', id: 'card-options' }),
            h('section', { class: 'card card-fold', id: 'card-media' }),
          ),
          h('div', { class: 'panel-foot', id: 'actions' }),
        ),
        h(
          'section',
          { class: 'sheet', 'aria-label': 'Conversion result' },
          h(
            'div',
            { class: 'tabs', role: 'tablist', 'aria-label': 'Conversion result' },
            VIEWS.map((v) =>
              h('button', { type: 'button', role: 'tab', id: `tab-${v.id}`, class: 'tab', 'aria-controls': `view-${v.id}`, onclick: () => this.showView(v.id), onkeydown: (e: Event) => this.moveTab(e as KeyboardEvent) }, v.label),
            ),
          ),
          h('div', { class: 'view', id: 'view-timeline', role: 'tabpanel', 'aria-labelledby': 'tab-timeline' }, h('section', { id: 'card-timeline' })),
          h(
            'div',
            { class: 'view view-xml', id: 'view-xml', role: 'tabpanel', 'aria-labelledby': 'tab-xml' },
            h('div', { class: 'xml-toolbar', id: 'xml-toolbar' }),
            h('div', { class: 'xml-body', id: 'xml-body' }, this.viewer.element),
          ),
          h(
            'div',
            { class: 'view view-checks', id: 'view-checks', role: 'tabpanel', 'aria-labelledby': 'tab-checks' },
            h('section', { id: 'card-validation' }),
            h('section', { id: 'card-report' }),
            h('section', { id: 'card-file' }),
          ),
        ),
      ),
    );
    this.renderFormatCard();
    this.renderSequenceCard();
    this.renderOptionsCard();
    this.renderMediaCard();
    this.renderTimelineCard();
    this.renderFileCard();
    this.showView(this.view);
  }

  private showView(view: View, focus = false): void {
    this.view = view;
    for (const v of VIEWS) {
      const on = v.id === view;
      const tab = document.getElementById(`tab-${v.id}`);
      const panel = document.getElementById(`view-${v.id}`);
      if (!tab || !panel) return;
      tab.setAttribute('aria-selected', String(on));
      tab.tabIndex = on ? 0 : -1;
      panel.hidden = !on;
      if (on && focus) tab.focus();
    }
  }

  private moveTab(e: KeyboardEvent): void {
    const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    const i = VIEWS.findIndex((v) => v.id === this.view);
    this.showView(VIEWS[(i + step + VIEWS.length) % VIEWS.length].id, true);
  }

  /** Details of the uploaded file and of its analysis. */
  private renderFileCard(): void {
    const { loaded, fileSize } = this.state;
    if (!loaded) return;
    const { timings, project } = loaded;
    const rows: [string, string | undefined][] = [
      ['Size', `${formatBytes(fileSize ?? 0)}${loaded.compressed ? `, gzip → ${formatBytes(loaded.xmlBytes)} of XML` : ', uncompressed XML'}`],
      ['Created with', project.createdWith && `Premiere ${project.createdWith}`],
      ['Saved with', project.modifiedWith && `Premiere ${project.modifiedWith}`],
      ['Analyzed in', `${formatMs(timings.decode + timings.parse + timings.analyze)} (decompression ${formatMs(timings.decode)}, XML parsing ${formatMs(timings.parse)}, analysis ${formatMs(timings.analyze)})`],
    ];
    mount(
      $('#card-file'),
      h('h2', { class: 'view-title' }, 'Project file'),
      h('dl', { class: 'facts' }, rows.filter(([, v]) => v).map(([k, v]) => h('div', {}, h('dt', {}, k), h('dd', {}, v)))),
    );
  }

  private renderFormatCard(): void {
    const card = $('#card-format');
    mount(
      card,
      h('h2', { class: 'card-title' }, 'Convert it to'),
      h(
        'div',
        { class: 'formats', role: 'radiogroup', 'aria-label': 'Output format' },
        exporters.map((ex) =>
          h(
            'button',
            {
              type: 'button',
              role: 'radio',
              class: 'format',
              'aria-checked': ex.id === this.state.format ? 'true' : 'false',
              onclick: () => this.setFormat(ex.id),
            },
            h('span', { class: 'format-label' }, ex.label),
            h('span', { class: 'format-ext' }, `.${ex.extension}`),
            h('span', { class: 'format-desc' }, ex.description),
          ),
        ),
      ),
    );
  }

  private setFormat(format: ExportFormatId): void {
    if (format === this.state.format) return;
    this.state.format = format;
    localStorage.setItem(FORMAT_KEY, format);
    this.renderFormatCard();
    document.querySelector<HTMLElement>('.format[aria-checked="true"]')?.focus({ preventScroll: true });
    void this.runConversion();
  }

  private renderSequenceCard(): void {
    const { loaded, selected, focused } = this.state;
    if (!loaded) return;
    const seqs = loaded.project.sequences;
    const card = $('#card-sequences');
    const all = selected.length === seqs.length;
    mount(
      card,
      h(
        'div',
        { class: 'card-head' },
        h('h2', { class: 'card-title' }, 'Sequences ', h('span', { class: 'count' }, `${selected.length}/${seqs.length}`)),
        seqs.length > 1
          ? h(
              'button',
              {
                class: 'btn-link',
                type: 'button',
                onclick: () => {
                  this.state.selected = all ? [focused ?? seqs[0].id] : seqs.map((s) => s.id);
                  this.renderSequenceCard();
                  void this.runConversion();
                },
              },
              all ? 'Only the previewed one' : 'Select all',
            )
          : null,
      ),
      h(
        'ul',
        { class: 'seq-list', role: 'list' },
        seqs.map((s) => this.sequenceItem(s, selected.includes(s.id), s.id === focused)),
      ),
      seqs.length > 1 ? h('p', { class: 'card-note' }, 'The selected sequences go into the same file; nested ones are included automatically.') : null,
    );
  }

  private sequenceItem(s: SequenceModel, checked: boolean, focused: boolean): HTMLElement {
    const id = `seq-${s.id}`;
    const dur = ticksToFrames(s.durationTicks, s.frameRate).frames;
    const box = h('input', { type: 'checkbox', id, checked });
    box.addEventListener('change', () => {
      const set = new Set(this.state.selected);
      if (box.checked) set.add(s.id);
      else set.delete(s.id);
      this.state.selected = [...set];
      this.state.focused = s.id;
      this.renderSequenceCard();
      this.renderTimelineCard();
      void this.runConversion();
    });
    return h(
      'li',
      {
        class: `seq ${focused ? 'is-focused' : ''} ${checked ? 'is-checked' : ''}`,
        onclick: (e: Event) => {
          if ((e.target as HTMLElement).closest('input,label')) return;
          this.state.focused = s.id;
          this.renderSequenceCard();
          this.renderTimelineCard();
        },
      },
      box,
      h(
        'label',
        { for: id },
        h('span', { class: 'seq-name' }, s.name),
        h(
          'span',
          { class: 'seq-meta' },
          `${frameRateLabel(s.frameRate)}${s.dropFrame ? ' DF' : ''} · ${s.width}×${s.height}${s.fieldOrder !== 'progressive' ? 'i' : ''} · ${framesToTimecode(dur, s.frameRate, s.dropFrame)} · ${plural(clipCount(s), 'clip', 'clips')}`,
        ),
        s.binPath.length ? h('span', { class: 'seq-bin' }, s.binPath.join(' / ')) : null,
      ),
    );
  }

  private renderOptionsCard(): void {
    const card = $('#card-options');
    const rules = this.state.rules;
    const open = card.querySelector('details')?.open ?? rules.length > 0;
    const rows = rules.map((rule, i) => {
      const from = h('input', { type: 'text', value: rule.from, placeholder: '/Volumes/Media', 'aria-label': `Original path ${i + 1}`, spellcheck: 'false' });
      const to = h('input', { type: 'text', value: rule.to, placeholder: 'D:\\Media', 'aria-label': `New path ${i + 1}`, spellcheck: 'false' });
      const onInput = () => {
        rule.from = from.value;
        rule.to = to.value;
        clearTimeout(this.remapTimer);
        this.remapTimer = window.setTimeout(() => void this.runConversion(), 250);
      };
      from.addEventListener('input', onInput);
      to.addEventListener('input', onInput);
      return h(
        'div',
        { class: 'remap-row' },
        from,
        h('span', { class: 'remap-arrow', 'aria-hidden': 'true', html: icons.arrowDown }),
        to,
        h(
          'button',
          {
            class: 'btn-icon',
            type: 'button',
            'aria-label': `Remove rule ${i + 1}`,
            html: icons.trash,
            onclick: () => {
              rules.splice(i, 1);
              this.renderOptionsCard();
              void this.runConversion();
            },
          },
        ),
      );
    });
    mount(
      card,
      h(
        'details',
        { open },
        h('summary', {}, 'Remap media paths', rules.length ? h('span', { class: 'count' }, plural(rules.length, 'rule', 'rules')) : null),
        h('p', { class: 'card-note' }, 'Replaces the start of each path, useful when the media is on another drive or operating system.'),
        rows,
        h(
          'button',
          {
            class: 'btn btn-quiet btn-sm',
            type: 'button',
            onclick: () => {
              const firstPath = this.state.loaded?.project.media.find((m) => m.path)?.path ?? '';
              const guess = firstPath.includes('/') || firstPath.includes('\\') ? firstPath.replace(/[\\/][^\\/]*$/, '') : '';
              rules.push({ from: rules.length ? '' : guess, to: '' });
              this.renderOptionsCard();
              (card.querySelectorAll<HTMLInputElement>('.remap-row input')[rules.length * 2 - 1] ?? null)?.focus();
            },
          },
          'Add rule',
        ),
      ),
    );
  }

  private renderMediaCard(): void {
    const media = this.state.loaded?.project.media ?? [];
    const card = $('#card-media');
    const files = media.filter((m) => !m.synthetic);
    const generated = media.length - files.length;
    const offline = files.filter((m) => !m.path).length;
    mount(
      card,
      h(
        'details',
        {},
        h(
          'summary',
          {},
          'Media used',
          h('span', { class: 'count' }, `${plural(files.length, 'file', 'files')}${generated ? ` · ${generated} generated` : ''}${offline ? ` · ${offline} without a path` : ''}`),
        ),
        files.length
          ? h(
              'ul',
              { class: 'media-list' },
              files.map((m) =>
                h(
                  'li',
                  {},
                  h('span', { class: 'media-name' }, m.name),
                  h('span', { class: 'media-path', title: m.path ?? '' }, m.path ?? 'path not available'),
                  h(
                    'span',
                    { class: 'media-meta' },
                    [
                      m.isStill ? 'image' : m.hasVideo && m.width ? `${m.width}×${m.height}` : null,
                      m.frameRate && !m.isStill ? frameRateLabel(m.frameRate) : null,
                      m.hasAudio ? `${m.audioChannels ? `${m.audioChannels} ch` : 'audio'}${m.audioSampleRate ? ` ${m.audioSampleRate / 1000} kHz` : ''}` : null,
                    ]
                      .filter(Boolean)
                      .join(' · '),
                  ),
                ),
              ),
            )
          : h('p', { class: 'card-note' }, 'The project uses no external media files.'),
      ),
    );
  }

  private renderTimelineCard(): void {
    const seq = this.state.loaded?.project.sequences.find((s) => s.id === this.state.focused);
    const card = $('#card-timeline');
    if (!seq) {
      mount(card);
      return;
    }
    const start = ticksToFrames(seq.startTimecodeTicks, seq.frameRate).frames;
    const dur = ticksToFrames(seq.durationTicks, seq.frameRate).frames;
    const stat = (label: string, value: string) => h('div', {}, h('dt', {}, label), h('dd', {}, value));
    mount(
      card,
      h('h2', { class: 'tl-title' }, seq.name),
      h(
        'dl',
        { class: 'stats' },
        stat('Duration', framesToTimecode(dur, seq.frameRate, seq.dropFrame)),
        stat('Start timecode', framesToTimecode(start, seq.frameRate, seq.dropFrame)),
        stat('Frame rate', `${frameRateLabel(seq.frameRate)}${seq.dropFrame ? ' DF' : ''}`),
        stat('Format', `${seq.width}×${seq.height}${seq.fieldOrder === 'progressive' ? 'p' : seq.fieldOrder === 'upper' ? 'i, upper field first' : 'i, lower field first'}`),
        stat('Tracks', `${seq.videoTracks.length} video, ${seq.audioTracks.length} audio`),
        stat('Clips', String(clipCount(seq))),
        stat('Markers', String(seq.markers.length)),
      ),
      renderTimeline(seq),
      h(
        'div',
        { class: 'tl-legend', 'aria-hidden': 'true' },
        [
          ['tl-video', 'Video'],
          ['tl-audio', 'Audio'],
          ['tl-graphic', 'Graphic'],
          ['tl-nested', 'Nested'],
          ['tl-transition', 'Transition'],
          ['tl-disabled', 'Disabled'],
        ].map(([cls, label]) => h('span', {}, h('i', { class: cls }), label)),
      ),
    );
  }

  // ────────────────────────────── Output ──────────────────────────────

  private updateOutput(): void {
    if (!this.viewer || !this.state.loaded) return;
    const { result, exportError } = this.state;
    const toolbar = $('#xml-toolbar');
    const body = $('#xml-body');
    body.querySelector('.xml-placeholder')?.remove();

    if (!result) {
      mount(toolbar, h('h2', { class: 'xml-name' }, 'No XML yet'));
      this.viewer.element.hidden = true;
      body.append(h('div', { class: 'xml-placeholder' }, exportError ? this.errorCard(exportError) : 'Select at least one sequence.'));
    } else {
      this.viewer.element.hidden = false;
      this.viewer.setText(result.xml);
      const bytes = new TextEncoder().encode(result.xml).length;
      const search = h('input', { type: 'search', placeholder: 'Search the XML', 'aria-label': 'Search the XML', spellcheck: 'false' });
      const counter = h('span', { class: 'search-count', 'aria-live': 'polite' });
      search.addEventListener('input', () => {
        this.searchMatches = this.viewer!.search(search.value);
        this.searchIndex = -1;
        counter.textContent = search.value.trim() && !this.searchMatches.length ? 'no results' : '';
        if (this.searchMatches.length) this.stepSearch(1, counter);
      });
      search.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          this.stepSearch(e.shiftKey ? -1 : 1, counter);
        } else if (e.key === 'Escape') {
          search.value = '';
          search.dispatchEvent(new Event('input'));
        }
      });
      mount(
        toolbar,
        h(
          'div',
          { class: 'xml-file' },
          h('h2', { class: 'xml-name', title: result.fileName }, result.fileName),
          h('p', { class: 'xml-meta' }, `${plural(this.viewer.lineCount, 'line', 'lines')}, ${formatBytes(bytes)}`),
        ),
        h('label', { class: 'search' }, h('span', { html: icons.search }), search, counter),
      );
      this.searchMatches = [];
      this.searchIndex = -1;
    }
    this.updateActions();
    this.updateValidation();
    this.updateReport();
  }

  /** Issues found while reading the project and while exporting it. */
  private issues(): Issue[] {
    return [...(this.state.loaded?.project.issues ?? []), ...(this.state.result?.issues ?? [])];
  }

  /** Bottom of the card: outcome, download and copy. */
  private updateActions(): void {
    const foot = document.getElementById('actions');
    if (!foot) return;
    const { result, report, exportError } = this.state;
    if (!result) {
      mount(
        foot,
        h('p', { class: 'outcome is-ko', role: 'alert' }, h('span', { html: icons.alert }), exportError instanceof Error ? exportError.message : 'Select at least one sequence.'),
        h('button', { class: 'btn btn-primary', type: 'button', disabled: true }, 'Download'),
      );
      return;
    }
    const ext = result.fileName.split('.').pop();
    const valid = report?.valid ?? false;
    const notes = this.issues().length;
    const copyBtn = h(
      'button',
      { class: 'btn btn-quiet', id: 'copy-btn', type: 'button', title: 'Copy to clipboard (⌘⇧C / Ctrl+Shift+C)', onclick: () => void this.copy(copyBtn) },
      h('span', { class: 'btn-text' }, 'Copy'),
    );
    mount(
      foot,
      h(
        'button',
        { class: `outcome ${valid ? 'is-ok' : 'is-ko'}`, type: 'button', title: 'Show the checks', onclick: () => this.showView('checks') },
        h('span', { html: valid ? icons.check : icons.alert }),
        `${valid ? 'Valid XML' : 'The XML has errors'}${notes ? `, ${plural(notes, 'thing', 'things')} to know` : ''}`,
      ),
      h(
        'div',
        { class: 'foot-buttons' },
        h('button', { class: 'btn btn-primary', type: 'button', title: 'Download (⌘S / Ctrl+S)', onclick: () => this.download() }, `Download .${ext}`),
        copyBtn,
      ),
      ext !== 'xml'
        ? h('button', { class: 'btn-link', type: 'button', title: 'Same content, .xml extension (for software that requires it)', onclick: () => this.download('xml') }, 'Download as .xml instead')
        : null,
    );
  }

  private stepSearch(dir: 1 | -1, counter: HTMLElement): void {
    const n = this.searchMatches.length;
    if (!n || !this.viewer) return;
    this.searchIndex = (this.searchIndex + dir + n) % n;
    this.viewer.focusMatch(this.searchMatches[this.searchIndex]);
    counter.textContent = `${this.searchIndex + 1}/${n}`;
  }

  private messageList(messages: ValidationMessage[], limit = 200): HTMLElement {
    return h(
      'ul',
      { class: 'msg-list' },
      messages.slice(0, limit).map((m) =>
        h(
          'li',
          { class: `msg msg-${m.level}` },
          h(
            'button',
            {
              type: 'button',
              class: 'msg-btn',
              disabled: m.line === undefined,
              title: m.path ?? '',
              onclick: () => {
                if (m.line === undefined) return;
                this.showView('xml');
                this.viewer?.scrollToLine(m.line);
              },
            },
            h('span', { class: 'msg-icon', html: m.level === 'error' ? icons.error : icons.alert }),
            h('span', { class: 'msg-text' }, m.message),
            m.line !== undefined ? h('span', { class: 'msg-line' }, `line ${m.line}`) : null,
          ),
        ),
      ),
      messages.length > limit ? h('li', { class: 'msg msg-more' }, `… ${messages.length - limit} more messages`) : null,
    );
  }

  private updateValidation(): void {
    const card = document.getElementById('card-validation');
    if (!card) return;
    const { report, customSchema, custom, result } = this.state;
    const status = (ok: boolean, label: string) => h('span', { class: `status ${ok ? 'is-ok' : 'is-ko'}` }, h('span', { html: ok ? icons.check : icons.error }), label);

    const builtIn = report
      ? h(
          'div',
          { class: 'val-block' },
          h(
            'div',
            { class: 'val-head' },
            status(report.valid, report.valid ? 'Valid XML' : 'Invalid XML'),
            h('span', { class: 'val-schema' }, report.schemaName),
          ),
          h(
            'p',
            { class: 'val-meta' },
            `${report.wellFormed ? 'Well-formed' : 'Not well-formed'}, ${plural(report.errorCount, 'error', 'errors')}, ${plural(report.warningCount, 'warning', 'warnings')}. Checked ${plural(report.elementCount, 'element', 'elements')} in ${formatMs(report.durationMs)}.`,
          ),
          report.messages.length ? this.messageList(report.messages) : null,
        )
      : h('p', { class: 'card-note' }, result ? '' : 'No XML to validate.');

    let customBlock: HTMLElement;
    if (!customSchema && custom?.status !== 'error') {
      customBlock = h(
        'button',
        { class: 'btn btn-quiet btn-sm', type: 'button', onclick: () => this.schemaInput.click() },
        'Add your own XSD, DTD or RelaxNG schema',
      );
    } else {
      const head = h(
        'div',
        { class: 'val-head' },
        custom?.status === 'pending'
          ? h('span', { class: 'status is-pending' }, h('span', { class: 'spinner spinner-sm' }), 'Validating…')
          : custom?.status === 'done'
            ? status(custom.result.valid, custom.result.valid ? 'Valid against the schema' : 'Invalid against the schema')
            : status(false, 'Schema cannot be used'),
        h('span', { class: 'val-schema' }, customSchema ? `${customSchema.fileName} (${customSchema.kind.toUpperCase()})` : ''),
        h('button', {
          class: 'btn-icon',
          type: 'button',
          'aria-label': 'Remove the schema',
          html: icons.close,
          onclick: () => {
            this.state.customSchema = undefined;
            this.state.custom = undefined;
            this.updateValidation();
          },
        }),
      );
      customBlock = h(
        'div',
        { class: 'val-block val-custom' },
        head,
        custom?.status === 'error' ? h('p', { class: 'val-meta' }, custom.message) : null,
        custom?.status === 'done' ? h('p', { class: 'val-meta' }, `${plural(custom.result.messages.length, 'message', 'messages')}, checked in ${formatMs(custom.result.durationMs)}.`) : null,
        custom?.status === 'done' && custom.result.messages.length ? this.messageList(custom.result.messages) : null,
        h('button', { class: 'btn-link', type: 'button', onclick: () => this.schemaInput.click() }, 'Change schema'),
      );
    }
    mount(card, h('h2', { class: 'view-title' }, 'Validation'), builtIn, customBlock);
  }

  private updateReport(): void {
    const card = document.getElementById('card-report');
    if (!card) return;
    const issues = this.issues();
    const stats = this.state.result?.stats;
    const levels = { error: 0, warning: 0, info: 0 } as Record<Issue['level'], number>;
    for (const i of issues) levels[i.level]++;
    const order: Issue['level'][] = ['error', 'warning', 'info'];
    const sorted = [...issues].sort((a, b) => order.indexOf(a.level) - order.indexOf(b.level));
    const list = h(
      'ul',
      { class: 'msg-list' },
      sorted.map((i) =>
        h(
          'li',
          { class: `msg msg-${i.level}` },
          h(
            'div',
            { class: 'msg-btn' },
            h('span', { class: 'msg-icon', html: i.level === 'error' ? icons.error : i.level === 'warning' ? icons.alert : icons.info }),
            h('span', { class: 'msg-text' }, i.message, i.context ? h('span', { class: 'msg-context' }, i.context) : null),
            h('code', { class: 'msg-code' }, i.code),
          ),
        ),
      ),
    );
    mount(
      card,
      h('h2', { class: 'view-title' }, 'Conversion report'),
      stats
        ? h(
            'div',
            { class: 'mini-stats' },
            [
              [stats.sequences, 'sequence', 'sequences'],
              [stats.clips, 'clip', 'clips'],
              [stats.media, 'media', 'media'],
              [stats.transitions, 'transition', 'transitions'],
              [stats.markers, 'marker', 'markers'],
              [stats.skipped, 'skipped', 'skipped'],
            ].map(([n, one, many]) => h('span', {}, h('b', {}, String(n)), ` ${n === 1 ? one : many}`)),
          )
        : null,
      issues.length
        ? h(
            'p',
            { class: 'val-meta' },
            [levels.error && plural(levels.error, 'error', 'errors'), levels.warning && plural(levels.warning, 'warning', 'warnings'), levels.info && plural(levels.info, 'note', 'notes')].filter(Boolean).join(', '),
          )
        : h('p', { class: 'val-meta' }, 'No issues found. Effects, keyframes, audio mix and clip markers are never converted and are not listed here.'),
      issues.length ? list : null,
    );
  }

  // ────────────────────────────── Actions ─────────────────────────────

  private async copy(button: HTMLElement): Promise<void> {
    const xml = this.state.result?.xml;
    if (!xml) return;
    let ok = false;
    try {
      await navigator.clipboard.writeText(xml);
      ok = true;
    } catch {
      const area = h('textarea', { 'aria-hidden': 'true', class: 'sr-only' });
      area.value = xml;
      document.body.append(area);
      area.select();
      ok = document.execCommand('copy');
      area.remove();
    }
    const text = button.querySelector('.btn-text');
    if (ok) {
      button.classList.add('is-done');
      if (text) text.textContent = 'Copied';
      this.announce('XML copied to the clipboard.');
      setTimeout(() => {
        button.classList.remove('is-done');
        if (text) text.textContent = 'Copy';
      }, 1800);
    } else {
      this.announce('Copy failed: the browser denied access to the clipboard. Use the download instead.');
      if (text) text.textContent = 'Not allowed';
      setTimeout(() => {
        if (text) text.textContent = 'Copy';
      }, 2500);
    }
  }

  private download(forceExt?: string): void {
    const result = this.state.result;
    if (!result) return;
    const name = forceExt ? result.fileName.replace(/\.[^.]+$/, `.${forceExt}`) : result.fileName;
    const blob = new Blob([result.xml], { type: result.mimeType });
    const url = URL.createObjectURL(blob);
    const a = h('a', { href: url, download: name });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
    this.announce(`Download of ${name} started.`);
  }

  private announce(message: string): void {
    this.live.textContent = '';
    requestAnimationFrame(() => (this.live.textContent = message));
  }

  /** Side sheet with the explanations, opened from the top bar. */
  private installAbout(): void {
    const dialog = $('#about') as HTMLDialogElement;
    for (const button of document.querySelectorAll<HTMLElement>('[data-about]')) {
      button.addEventListener('click', () => {
        dialog.showModal();
        const title = document.getElementById(button.dataset.about ?? '');
        title?.focus({ preventScroll: true });
        title?.scrollIntoView({ block: 'start' });
      });
    }
    dialog.addEventListener('click', (e) => {
      if (e.target === dialog || (e.target as HTMLElement).closest('[data-close]')) dialog.close();
    });
  }

  private installGlobalDrop(): void {
    const overlay = h('div', { class: 'drop-overlay', 'aria-hidden': 'true' }, h('p', {}, 'Drop it to convert'));
    document.body.append(overlay);
    let depth = 0;
    const hasFiles = (e: DragEvent) => Array.from(e.dataTransfer?.types ?? []).includes('Files');
    window.addEventListener('dragenter', (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth++;
      document.body.classList.add('is-dragging');
    });
    window.addEventListener('dragover', (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
    });
    window.addEventListener('dragleave', (e) => {
      if (!hasFiles(e)) return;
      depth = Math.max(0, depth - 1);
      if (depth === 0) document.body.classList.remove('is-dragging');
    });
    window.addEventListener('drop', (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth = 0;
      document.body.classList.remove('is-dragging');
      const files = Array.from(e.dataTransfer?.files ?? []);
      if (files.length > 1) this.announce('You can convert one project at a time: using the first file.');
      if (files[0]) void this.loadFile(files[0]);
    });
  }

  private installShortcuts(): void {
    window.addEventListener('keydown', (e) => {
      const mod = e.metaKey || e.ctrlKey;
      if (!mod) return;
      const key = e.key.toLowerCase();
      if (key === 'o') {
        e.preventDefault();
        this.openPicker();
      } else if (key === 's' && this.state.result) {
        e.preventDefault();
        this.download();
      } else if (key === 'c' && e.shiftKey && this.state.result) {
        e.preventDefault();
        const btn = document.getElementById('copy-btn');
        if (btn) void this.copy(btn);
      } else if (key === 'f' && this.state.result) {
        const input = document.querySelector<HTMLInputElement>('.search input');
        if (input) {
          e.preventDefault();
          this.showView('xml');
          input.focus();
          input.select();
        }
      }
    });
  }
}
