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
    const drop = this.dropzone();
    mount(
      this.main,
      h(
        'section',
        { class: 'landing' },
        h(
          'div',
          { class: 'hero' },
          h('p', { class: 'eyebrow' }, 'Timeline interchange · in the browser'),
          h('h1', {}, 'Your Premiere Pro edit, ', h('em', {}, 'ready'), ' for Final Cut and Resolve.'),
          h(
            'p',
            { class: 'lede' },
            'Drop a ',
            h('code', {}, '.prproj'),
            ' project: sequences, clips, audio links, dissolves and markers are converted to XMEML or FCPXML 1.9 and validated. The file never leaves your computer.',
          ),
        ),
        error ? this.errorCard(error, fileName) : null,
        drop,
        h(
          'div',
          { class: 'facts' },
          this.fact('01', 'Analysis', 'Decompresses the project and rebuilds its sequences, tracks, media and timecode with tick precision (1/254,016,000,000 s).'),
          this.fact('02', 'Conversion', 'XMEML v4 for Resolve, Premiere and FCP7; FCPXML 1.9 for Final Cut Pro, with storylines, connected clips and compound clips.'),
          this.fact('03', 'Validation', 'Structural checks for both formats, plus consistency checks; you can add your own XSD, DTD or RelaxNG schema.'),
        ),
        h(
          'details',
          { class: 'scope' },
          h('summary', {}, 'What is converted and what is not'),
          h(
            'div',
            { class: 'scope-grid' },
            h(
              'div',
              {},
              h('h3', {}, 'Converted'),
              h(
                'ul',
                {},
                h('li', {}, 'Sequences, including nested ones, with frame rate, resolution, field order and start timecode (drop-frame included)'),
                h('li', {}, 'Video and audio clips with in/out points, speed and disabled state'),
                h('li', {}, 'Links between video and audio, source channels'),
                h('li', {}, 'Cross dissolves and audio crossfades'),
                h('li', {}, 'Sequence markers, with duration and comments; chapter markers'),
                h('li', {}, 'Media paths, with optional remapping'),
              ),
            ),
            h(
              'div',
              {},
              h('h3', {}, 'Not converted'),
              h(
                'ul',
                {},
                h('li', {}, 'Effects, color correction and keyframes (not listed in the report)'),
                h('li', {}, 'Essential Graphics: they become placeholder titles with the same name'),
                h('li', {}, 'Adjustment layers and captions (listed in the report)'),
                h('li', {}, 'Audio mix, audio effects and clip markers (not listed in the report)'),
              ),
            ),
          ),
        ),
      ),
    );
  }

  private fact(n: string, title: string, text: string): HTMLElement {
    return h('div', { class: 'fact' }, h('span', { class: 'fact-n' }, n), h('h2', {}, title), h('p', {}, text));
  }

  private dropzone(): HTMLElement {
    const zone = h(
      'div',
      {
        class: 'dropzone',
        role: 'button',
        tabindex: 0,
        'aria-label': 'Upload a Premiere Pro project: drop the file here or press Enter to choose it',
        onclick: (e: Event) => {
          if ((e.target as HTMLElement).closest('[data-sample]')) return;
          this.openPicker();
        },
        onkeydown: (e: Event) => {
          const k = (e as KeyboardEvent).key;
          if (k === 'Enter' || k === ' ') {
            e.preventDefault();
            this.openPicker();
          }
        },
      },
      h(
        'div',
        { class: 'dz-tracks', 'aria-hidden': 'true' },
        ['V2', 'V1', 'A1', 'A2'].map((t) => h('div', { class: 'dz-track' }, h('span', {}, t))),
        h('div', { class: 'dz-playhead' }),
      ),
      h(
        'div',
        { class: 'dz-content' },
        h('div', { class: 'dz-icon', html: icons.upload }),
        h('p', { class: 'dz-title' }, 'Drop your ', h('code', {}, '.prproj'), ' file here'),
        h('p', { class: 'dz-sub' }, 'or ', h('span', { class: 'link' }, 'choose a file'), ' · uncompressed project XML works too'),
        h(
          'button',
          {
            class: 'btn btn-ghost btn-sm',
            type: 'button',
            'data-sample': true,
            onclick: (e: Event) => {
              e.stopPropagation();
              void this.loadSample();
            },
          },
          h('span', { html: icons.sample }),
          'Try a sample project',
        ),
      ),
    );
    return zone;
  }

  private renderLoading(fileName: string): void {
    document.body.dataset.view = 'landing';
    mount(
      this.main,
      h(
        'section',
        { class: 'landing' },
        h(
          'div',
          { class: 'dropzone is-busy', 'aria-busy': 'true' },
          h('div', { class: 'dz-tracks', 'aria-hidden': 'true' }, ['V2', 'V1', 'A1', 'A2'].map((t) => h('div', { class: 'dz-track' }, h('span', {}, t))), h('div', { class: 'dz-playhead' })),
          h('div', { class: 'dz-content' }, h('div', { class: 'spinner' }), h('p', { class: 'dz-title' }, 'Analyzing ', h('strong', {}, fileName), '…'), h('p', { class: 'dz-sub' }, 'Decompressing and reading the sequences locally')),
        ),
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
      h('div', { class: 'error-icon', html: icons.alert }),
      h(
        'div',
        {},
        h('h2', {}, title, fileName ? h('span', { class: 'error-file' }, ` · ${fileName}`) : null),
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
    const p = loaded.project;
    this.viewer = new XmlViewer();
    const timings = loaded.timings;

    mount(
      this.main,
      h(
        'section',
        { class: 'workspace' },
        h(
          'header',
          { class: 'project-bar' },
          h('div', { class: 'pb-file', html: icons.file }),
          h(
            'div',
            { class: 'pb-main' },
            h('h1', { title: fileName }, fileName ?? ''),
            h(
              'p',
              { class: 'pb-meta' },
              h('span', {}, `${formatBytes(fileSize ?? 0)}${loaded.compressed ? ` · gzip → ${formatBytes(loaded.xmlBytes)} XML` : ' · uncompressed XML'}`),
              p.createdWith ? h('span', {}, `Created with Premiere ${p.createdWith}`) : null,
              p.modifiedWith ? h('span', {}, `saved with ${p.modifiedWith}`) : null,
              h('span', { title: `Decompression ${formatMs(timings.decode)} · XML parsing ${formatMs(timings.parse)} · analysis ${formatMs(timings.analyze)}` }, `Analyzed in ${formatMs(timings.decode + timings.parse + timings.analyze)}`),
            ),
          ),
          h('button', { class: 'btn btn-ghost', type: 'button', onclick: () => this.openPicker(), title: 'Open another project (⌘O / Ctrl+O)' }, h('span', { html: icons.reset }), 'Another file'),
        ),
        h(
          'div',
          { class: 'ws-grid' },
          h(
            'aside',
            { class: 'ws-side' },
            h('section', { class: 'card', id: 'card-format' }),
            h('section', { class: 'card', id: 'card-sequences' }),
            h('section', { class: 'card', id: 'card-options' }),
            h('section', { class: 'card', id: 'card-media' }),
          ),
          h(
            'div',
            { class: 'ws-main' },
            h('section', { class: 'card card-timeline', id: 'card-timeline' }),
            h(
              'section',
              { class: 'card card-xml', id: 'card-xml' },
              h('div', { class: 'xml-toolbar', id: 'xml-toolbar' }),
              h('div', { class: 'xml-body', id: 'xml-body' }, this.viewer.element),
            ),
            h('div', { class: 'ws-pair' }, h('section', { class: 'card', id: 'card-validation' }), h('section', { class: 'card', id: 'card-report' })),
          ),
        ),
      ),
    );
    this.renderFormatCard();
    this.renderSequenceCard();
    this.renderOptionsCard();
    this.renderMediaCard();
    this.renderTimelineCard();
  }

  private renderFormatCard(): void {
    const card = $('#card-format');
    mount(
      card,
      h('h2', { class: 'card-title' }, 'Output format'),
      h(
        'div',
        { class: 'segmented', role: 'radiogroup', 'aria-label': 'Output format' },
        exporters.map((ex) =>
          h(
            'button',
            {
              type: 'button',
              role: 'radio',
              class: `seg ${ex.id === this.state.format ? 'is-on' : ''}`,
              'aria-checked': ex.id === this.state.format ? 'true' : 'false',
              onclick: () => this.setFormat(ex.id),
            },
            h('span', { class: 'seg-label' }, ex.label),
            h('span', { class: 'seg-ext' }, `.${ex.extension}`),
            h('span', { class: 'seg-desc' }, ex.description),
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
        h('span', { class: 'remap-arrow', 'aria-hidden': 'true' }, '→'),
        to,
        h(
          'button',
          {
            class: 'btn-icon',
            type: 'button',
            'aria-label': 'Remove rule',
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
      h('h2', { class: 'card-title' }, 'Remap media paths'),
      h('p', { class: 'card-note' }, 'Replaces the start of each path, useful when the media is on another drive or operating system.'),
      rows,
      h(
        'button',
        {
          class: 'btn btn-ghost btn-sm',
          type: 'button',
          onclick: () => {
            const firstPath = this.state.loaded?.project.media.find((m) => m.path)?.path ?? '';
            const guess = firstPath.includes('/') || firstPath.includes('\\') ? firstPath.replace(/[\\/][^\\/]*$/, '') : '';
            rules.push({ from: rules.length ? '' : guess, to: '' });
            this.renderOptionsCard();
            (card.querySelectorAll<HTMLInputElement>('.remap-row input')[rules.length * 2 - 1] ?? null)?.focus();
          },
        },
        h('span', { html: icons.plus }),
        'Add rule',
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
        { class: 'media-details' },
        h(
          'summary',
          {},
          h('span', { class: 'card-title' }, 'Media used'),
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
    const stat = (label: string, value: string) => h('div', { class: 'stat' }, h('span', { class: 'stat-label' }, label), h('span', { class: 'stat-value' }, value));
    mount(
      card,
      h(
        'div',
        { class: 'tl-head' },
        h('div', {}, h('p', { class: 'eyebrow' }, 'Sequence preview'), h('h2', { class: 'tl-title' }, seq.name)),
        h('div', { class: 'tc-readout', title: 'Sequence duration' }, framesToTimecode(dur, seq.frameRate, seq.dropFrame)),
      ),
      h(
        'div',
        { class: 'stats' },
        stat('Frame rate', `${frameRateLabel(seq.frameRate)}${seq.dropFrame ? ' DF' : ''}`),
        stat('Format', `${seq.width}×${seq.height}${seq.fieldOrder === 'progressive' ? 'p' : seq.fieldOrder === 'upper' ? 'i · upper' : 'i · lower'}`),
        stat('Start TC', framesToTimecode(start, seq.frameRate, seq.dropFrame)),
        stat('Tracks', `${seq.videoTracks.length}V · ${seq.audioTracks.length}A`),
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
      mount(toolbar, h('div', { class: 'xml-file' }, h('span', { class: 'xml-name' }, 'No XML')));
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
      const copyBtn = h('button', { class: 'btn btn-ghost', type: 'button', title: 'Copy to clipboard (⌘⇧C / Ctrl+Shift+C)', onclick: () => void this.copy(copyBtn) }, h('span', { html: icons.copy }), h('span', { class: 'btn-text' }, 'Copy'));
      const ext = result.fileName.split('.').pop();
      mount(
        toolbar,
        h(
          'div',
          { class: 'xml-file' },
          h('span', { class: 'xml-name', title: result.fileName }, result.fileName),
          h('span', { class: 'xml-meta' }, `${plural(this.viewer.lineCount, 'line', 'lines')} · ${formatBytes(bytes)}`),
        ),
        h('label', { class: 'search' }, h('span', { html: icons.search }), search, counter),
        h(
          'div',
          { class: 'xml-actions' },
          copyBtn,
          h('button', { class: 'btn btn-primary', type: 'button', title: 'Download (⌘S / Ctrl+S)', onclick: () => this.download() }, h('span', { html: icons.download }), h('span', { class: 'btn-text' }, `Download .${ext}`)),
          ext !== 'xml'
            ? h('button', { class: 'btn-link btn-alt-ext', type: 'button', title: 'Same content, .xml extension (for software that requires it)', onclick: () => this.download('xml') }, 'or as .xml')
            : null,
        ),
      );
      this.searchMatches = [];
      this.searchIndex = -1;
    }
    this.updateValidation();
    this.updateReport();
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
              onclick: () => m.line !== undefined && this.viewer?.scrollToLine(m.line),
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
            `${report.wellFormed ? 'Well-formed' : 'Not well-formed'} · ${plural(report.errorCount, 'error', 'errors')} · ${plural(report.warningCount, 'warning', 'warnings')} · ${plural(report.elementCount, 'element', 'elements')} · ${formatMs(report.durationMs)}`,
          ),
          report.messages.length ? this.messageList(report.messages) : null,
        )
      : h('p', { class: 'card-note' }, result ? '' : 'No XML to validate.');

    let customBlock: HTMLElement;
    if (!customSchema && custom?.status !== 'error') {
      customBlock = h(
        'button',
        { class: 'btn btn-ghost btn-sm', type: 'button', onclick: () => this.schemaInput.click() },
        h('span', { html: icons.schema }),
        'Also validate with an XSD, DTD or RelaxNG schema…',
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
        custom?.status === 'done' ? h('p', { class: 'val-meta' }, `${plural(custom.result.messages.length, 'message', 'messages')} · ${formatMs(custom.result.durationMs)}`) : null,
        custom?.status === 'done' && custom.result.messages.length ? this.messageList(custom.result.messages) : null,
        h('button', { class: 'btn-link', type: 'button', onclick: () => this.schemaInput.click() }, 'Change schema'),
      );
    }
    mount(card, h('h2', { class: 'card-title' }, 'Validation'), builtIn, customBlock);
  }

  private updateReport(): void {
    const card = document.getElementById('card-report');
    if (!card) return;
    const issues: Issue[] = [...(this.state.loaded?.project.issues ?? []), ...(this.state.result?.issues ?? [])];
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
      h('h2', { class: 'card-title' }, 'Conversion report'),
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
            [levels.error && plural(levels.error, 'error', 'errors'), levels.warning && plural(levels.warning, 'warning', 'warnings'), levels.info && plural(levels.info, 'note', 'notes')].filter(Boolean).join(' · '),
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
    const icon = button.querySelector('span');
    if (ok) {
      button.classList.add('is-done');
      if (text) text.textContent = 'Copied';
      if (icon) icon.innerHTML = icons.check;
      this.announce('XML copied to the clipboard.');
      setTimeout(() => {
        button.classList.remove('is-done');
        if (text) text.textContent = 'Copy';
        if (icon) icon.innerHTML = icons.copy;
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

  private installGlobalDrop(): void {
    const overlay = h('div', { class: 'drop-overlay', 'aria-hidden': 'true' }, h('div', { class: 'drop-overlay-inner' }, h('div', { html: icons.upload }), 'Drop to convert'));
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
        const btn = document.querySelector<HTMLElement>('.xml-actions .btn-ghost');
        if (btn) void this.copy(btn);
      } else if (key === 'f' && this.state.result) {
        const input = document.querySelector<HTMLInputElement>('.search input');
        if (input) {
          e.preventDefault();
          input.focus();
          input.select();
        }
      }
    });
  }
}
