/**
 * Interfaccia di Timeline Bridge: caricamento, analisi, scelta del formato,
 * anteprima, validazione, copia e download. Tutto avviene nel browser.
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

// ───────────────────────────── Stato ─────────────────────────────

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
  EMPTY_FILE: 'Il file è vuoto',
  FILE_TOO_LARGE: 'File troppo grande',
  CORRUPT_GZIP: 'Progetto danneggiato',
  NOT_XML: 'Formato non riconosciuto',
  XML_MALFORMED: 'XML del progetto danneggiato',
  NOT_PREMIERE: 'Non è un progetto Premiere Pro',
  UNSUPPORTED_AFTER_EFFECTS: 'Progetto After Effects non supportato',
  UNSUPPORTED_ZIP: 'Archivio ZIP non supportato',
  ALREADY_FCPXML: 'È già un file FCPXML',
  ALREADY_XMEML: 'È già un file XMEML',
  UNSUPPORTED_BINARY: 'File non compatibile',
  NO_SEQUENCES: 'Nessuna sequenza nel progetto',
  PROJECT_STRUCTURE: 'Struttura del progetto non valida',
  SEQUENCE_NOT_FOUND: 'Nessuna sequenza selezionata',
  EXPORT_FAILED: 'Conversione non riuscita',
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

  // ───────────────────────── Caricamento ─────────────────────────

  openPicker(): void {
    this.fileInput.click();
  }

  async loadFile(file: File): Promise<void> {
    if (file.size > MAX_INPUT_BYTES) {
      this.renderLanding(new ConversionError('FILE_TOO_LARGE', `Il file pesa ${formatBytes(file.size)}: il limite è 1 GB.`, 'Dividi il progetto in parti più piccole.'));
      return;
    }
    await this.loadBytes(file.name, file.size, () => file.arrayBuffer());
  }

  async loadSample(): Promise<void> {
    await this.loadBytes('Progetto di esempio.prproj', 0, async () => {
      const res = await fetch(new URL('esempio/progetto-di-esempio.prproj', document.baseURI));
      if (!res.ok) throw new Error(`Impossibile leggere il progetto di esempio (${res.status}).`);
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
      this.announce(`${fileName} analizzato: ${plural(project.sequences.length, 'sequenza', 'sequenze')}.`);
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
      this.state.custom = { status: 'error', message: `"${file.name}" non sembra uno schema XSD, DTD o RelaxNG.` };
      this.state.customSchema = undefined;
      this.updateValidation();
      return;
    }
    this.state.customSchema = { fileName: file.name, text, kind };
    await this.runCustomValidation();
  }

  // ───────────────────────── Conversione ─────────────────────────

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

  // ───────────────────────── Schermata iniziale ─────────────────────────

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
          h('p', { class: 'eyebrow' }, 'Interscambio di timeline · nel browser'),
          h('h1', {}, 'Il montaggio Premiere Pro, ', h('em', {}, 'pronto'), ' per Final Cut e Resolve.'),
          h(
            'p',
            { class: 'lede' },
            'Trascina un progetto ',
            h('code', {}, '.prproj'),
            ': sequenze, clip, collegamenti audio, dissolvenze e marker vengono convertiti in XMEML o FCPXML 1.9 e validati. Il file non lascia mai il tuo computer.',
          ),
        ),
        error ? this.errorCard(error, fileName) : null,
        drop,
        h(
          'div',
          { class: 'facts' },
          this.fact('01', 'Analisi', 'Decomprime il progetto e ne ricostruisce sequenze, tracce, media e timecode con precisione al tick (1/254.016.000.000 s).'),
          this.fact('02', 'Conversione', 'XMEML v4 per Resolve, Premiere e FCP7; FCPXML 1.9 per Final Cut Pro, con storyline, clip collegate e clip composte.'),
          this.fact('03', 'Validazione', 'Controllo strutturale sui modelli DTD dei due formati, più verifiche di coerenza; puoi aggiungere un tuo XSD, DTD o RelaxNG.'),
        ),
        h(
          'details',
          { class: 'scope' },
          h('summary', {}, 'Cosa viene convertito e cosa no'),
          h(
            'div',
            { class: 'scope-grid' },
            h(
              'div',
              {},
              h('h3', {}, 'Convertito'),
              h(
                'ul',
                {},
                h('li', {}, 'Sequenze, anche annidate, con frequenza, risoluzione, campo e timecode di partenza (drop-frame incluso)'),
                h('li', {}, 'Clip video e audio con punti di attacco/stacco, velocità e clip disattivate'),
                h('li', {}, 'Collegamenti tra video e audio, canali sorgente'),
                h('li', {}, 'Dissolvenze incrociate e dissolvenze audio'),
                h('li', {}, 'Marker di sequenza, con durata e commenti; marker capitolo'),
                h('li', {}, 'Percorsi dei media, con rimappatura opzionale'),
              ),
            ),
            h(
              'div',
              {},
              h('h3', {}, 'Non convertito (segnalato nel report)'),
              h(
                'ul',
                {},
                h('li', {}, 'Effetti, correzione colore, keyframe e livelli di regolazione'),
                h('li', {}, 'Grafiche Essential Graphics: diventano titoli segnaposto con lo stesso nome'),
                h('li', {}, 'Sottotitoli e marker delle clip'),
                h('li', {}, 'Mix audio (volumi, pan) ed effetti audio'),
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
        'aria-label': 'Carica un progetto Premiere Pro: trascina il file qui oppure premi Invio per sceglierlo',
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
        h('p', { class: 'dz-title' }, 'Trascina qui il progetto ', h('code', {}, '.prproj')),
        h('p', { class: 'dz-sub' }, 'oppure ', h('span', { class: 'link' }, 'scegli un file'), ' · anche XML del progetto non compresso'),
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
          'Prova con un progetto di esempio',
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
          h('div', { class: 'dz-content' }, h('div', { class: 'spinner' }), h('p', { class: 'dz-title' }, 'Analisi di ', h('strong', {}, fileName), '…'), h('p', { class: 'dz-sub' }, 'Decompressione e lettura delle sequenze in locale')),
        ),
      ),
    );
    this.announce(`Analisi di ${fileName} in corso.`);
  }

  private errorCard(error: unknown, fileName?: string): HTMLElement {
    const isConv = error instanceof ConversionError;
    const title = isConv ? (ERROR_TITLES[error.code] ?? 'Errore') : 'Errore inatteso';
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

  // ───────────────────────── Area di lavoro ─────────────────────────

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
              h('span', {}, `${formatBytes(fileSize ?? 0)}${loaded.compressed ? ` · gzip → ${formatBytes(loaded.xmlBytes)} XML` : ' · XML non compresso'}`),
              p.createdWith ? h('span', {}, `Creato con Premiere ${p.createdWith}`) : null,
              p.modifiedWith ? h('span', {}, `salvato con ${p.modifiedWith}`) : null,
              h('span', { title: `Decompressione ${formatMs(timings.decode)} · lettura XML ${formatMs(timings.parse)} · analisi ${formatMs(timings.analyze)}` }, `Analizzato in ${formatMs(timings.decode + timings.parse + timings.analyze)}`),
            ),
          ),
          h('button', { class: 'btn btn-ghost', type: 'button', onclick: () => this.openPicker(), title: 'Apri un altro progetto (⌘O / Ctrl+O)' }, h('span', { html: icons.reset }), 'Altro file'),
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
      h('h2', { class: 'card-title' }, 'Formato di uscita'),
      h(
        'div',
        { class: 'segmented', role: 'radiogroup', 'aria-label': 'Formato di uscita' },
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
        h('h2', { class: 'card-title' }, 'Sequenze ', h('span', { class: 'count' }, `${selected.length}/${seqs.length}`)),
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
              all ? 'Solo quella in anteprima' : 'Seleziona tutte',
            )
          : null,
      ),
      h(
        'ul',
        { class: 'seq-list', role: 'list' },
        seqs.map((s) => this.sequenceItem(s, selected.includes(s.id), s.id === focused)),
      ),
      seqs.length > 1 ? h('p', { class: 'card-note' }, 'Le sequenze selezionate finiscono nello stesso file; quelle annidate vengono incluse automaticamente.') : null,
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
          `${frameRateLabel(s.frameRate)}${s.dropFrame ? ' DF' : ''} · ${s.width}×${s.height}${s.fieldOrder !== 'progressive' ? 'i' : ''} · ${framesToTimecode(dur, s.frameRate, s.dropFrame)} · ${plural(clipCount(s), 'clip', 'clip')}`,
        ),
        s.binPath.length ? h('span', { class: 'seq-bin' }, s.binPath.join(' / ')) : null,
      ),
    );
  }

  private renderOptionsCard(): void {
    const card = $('#card-options');
    const rules = this.state.rules;
    const rows = rules.map((rule, i) => {
      const from = h('input', { type: 'text', value: rule.from, placeholder: '/Volumes/Media', 'aria-label': `Percorso originale ${i + 1}`, spellcheck: 'false' });
      const to = h('input', { type: 'text', value: rule.to, placeholder: 'D:\\Media', 'aria-label': `Nuovo percorso ${i + 1}`, spellcheck: 'false' });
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
            'aria-label': 'Rimuovi regola',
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
      h('h2', { class: 'card-title' }, 'Rimappa percorsi media'),
      h('p', { class: 'card-note' }, 'Sostituisce l’inizio dei percorsi, utile se i media sono su un altro disco o sistema operativo.'),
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
        'Aggiungi regola',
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
          h('span', { class: 'card-title' }, 'Media usati'),
          h('span', { class: 'count' }, `${files.length} file${generated ? ` · ${generated} generati` : ''}${offline ? ` · ${offline} senza percorso` : ''}`),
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
                  h('span', { class: 'media-path', title: m.path ?? '' }, m.path ?? 'percorso non disponibile'),
                  h(
                    'span',
                    { class: 'media-meta' },
                    [
                      m.isStill ? 'immagine' : m.hasVideo && m.width ? `${m.width}×${m.height}` : null,
                      m.frameRate && !m.isStill ? frameRateLabel(m.frameRate) : null,
                      m.hasAudio ? `${m.audioChannels ? `${m.audioChannels} can.` : 'audio'}${m.audioSampleRate ? ` ${m.audioSampleRate / 1000} kHz` : ''}` : null,
                    ]
                      .filter(Boolean)
                      .join(' · '),
                  ),
                ),
              ),
            )
          : h('p', { class: 'card-note' }, 'Il progetto non usa file multimediali esterni.'),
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
        h('div', {}, h('p', { class: 'eyebrow' }, 'Anteprima sequenza'), h('h2', { class: 'tl-title' }, seq.name)),
        h('div', { class: 'tc-readout', title: 'Durata della sequenza' }, framesToTimecode(dur, seq.frameRate, seq.dropFrame)),
      ),
      h(
        'div',
        { class: 'stats' },
        stat('Frequenza', `${frameRateLabel(seq.frameRate)}${seq.dropFrame ? ' DF' : ''}`),
        stat('Formato', `${seq.width}×${seq.height}${seq.fieldOrder === 'progressive' ? 'p' : seq.fieldOrder === 'upper' ? 'i · superiore' : 'i · inferiore'}`),
        stat('Inizio TC', framesToTimecode(start, seq.frameRate, seq.dropFrame)),
        stat('Tracce', `${seq.videoTracks.length}V · ${seq.audioTracks.length}A`),
        stat('Clip', String(clipCount(seq))),
        stat('Marker', String(seq.markers.length)),
      ),
      renderTimeline(seq),
      h(
        'div',
        { class: 'tl-legend', 'aria-hidden': 'true' },
        [
          ['tl-video', 'Video'],
          ['tl-audio', 'Audio'],
          ['tl-graphic', 'Grafica'],
          ['tl-nested', 'Annidata'],
          ['tl-transition', 'Transizione'],
          ['tl-disabled', 'Disattivata'],
        ].map(([cls, label]) => h('span', {}, h('i', { class: cls }), label)),
      ),
    );
  }

  // ───────────────────────── Uscita ─────────────────────────

  private updateOutput(): void {
    if (!this.viewer || !this.state.loaded) return;
    const { result, exportError } = this.state;
    const toolbar = $('#xml-toolbar');
    const body = $('#xml-body');
    body.querySelector('.xml-placeholder')?.remove();

    if (!result) {
      mount(toolbar, h('div', { class: 'xml-file' }, h('span', { class: 'xml-name' }, 'Nessun XML')));
      this.viewer.element.hidden = true;
      body.append(h('div', { class: 'xml-placeholder' }, exportError ? this.errorCard(exportError) : 'Seleziona almeno una sequenza.'));
    } else {
      this.viewer.element.hidden = false;
      this.viewer.setText(result.xml);
      const bytes = new TextEncoder().encode(result.xml).length;
      const search = h('input', { type: 'search', placeholder: 'Cerca nell’XML', 'aria-label': 'Cerca nell’XML', spellcheck: 'false' });
      const counter = h('span', { class: 'search-count', 'aria-live': 'polite' });
      search.addEventListener('input', () => {
        this.searchMatches = this.viewer!.search(search.value);
        this.searchIndex = -1;
        counter.textContent = search.value.trim() && !this.searchMatches.length ? 'nessun risultato' : '';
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
      const copyBtn = h('button', { class: 'btn btn-ghost', type: 'button', title: 'Copia negli appunti (⌘⇧C / Ctrl+Maiusc+C)', onclick: () => void this.copy(copyBtn) }, h('span', { html: icons.copy }), h('span', { class: 'btn-text' }, 'Copia'));
      const ext = result.fileName.split('.').pop();
      mount(
        toolbar,
        h(
          'div',
          { class: 'xml-file' },
          h('span', { class: 'xml-name', title: result.fileName }, result.fileName),
          h('span', { class: 'xml-meta' }, `${plural(this.viewer.lineCount, 'riga', 'righe')} · ${formatBytes(bytes)}`),
        ),
        h('label', { class: 'search' }, h('span', { html: icons.search }), search, counter),
        h(
          'div',
          { class: 'xml-actions' },
          copyBtn,
          h('button', { class: 'btn btn-primary', type: 'button', title: 'Scarica (⌘S / Ctrl+S)', onclick: () => this.download() }, h('span', { html: icons.download }), h('span', { class: 'btn-text' }, `Scarica .${ext}`)),
          ext !== 'xml'
            ? h('button', { class: 'btn-link btn-alt-ext', type: 'button', title: 'Stesso contenuto, estensione .xml (per programmi che la richiedono)', onclick: () => this.download('xml') }, 'oppure .xml')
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
            m.line !== undefined ? h('span', { class: 'msg-line' }, `riga ${m.line}`) : null,
          ),
        ),
      ),
      messages.length > limit ? h('li', { class: 'msg msg-more' }, `… altri ${messages.length - limit} messaggi`) : null,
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
            status(report.valid, report.valid ? 'XML valido' : 'XML non valido'),
            h('span', { class: 'val-schema' }, report.schemaName),
          ),
          h(
            'p',
            { class: 'val-meta' },
            `${report.wellFormed ? 'Ben formato' : 'Non ben formato'} · ${plural(report.errorCount, 'errore', 'errori')} · ${plural(report.warningCount, 'avviso', 'avvisi')} · ${plural(report.elementCount, 'elemento', 'elementi')} · ${formatMs(report.durationMs)}`,
          ),
          report.messages.length ? this.messageList(report.messages) : null,
        )
      : h('p', { class: 'card-note' }, result ? '' : 'Nessun XML da validare.');

    let customBlock: HTMLElement;
    if (!customSchema && custom?.status !== 'error') {
      customBlock = h(
        'button',
        { class: 'btn btn-ghost btn-sm', type: 'button', onclick: () => this.schemaInput.click() },
        h('span', { html: icons.schema }),
        'Valida anche con uno schema XSD, DTD o RelaxNG…',
      );
    } else {
      const head = h(
        'div',
        { class: 'val-head' },
        custom?.status === 'pending'
          ? h('span', { class: 'status is-pending' }, h('span', { class: 'spinner spinner-sm' }), 'Validazione…')
          : custom?.status === 'done'
            ? status(custom.result.valid, custom.result.valid ? 'Valido per lo schema' : 'Non valido per lo schema')
            : status(false, 'Schema non utilizzabile'),
        h('span', { class: 'val-schema' }, customSchema ? `${customSchema.fileName} (${customSchema.kind.toUpperCase()})` : ''),
        h('button', {
          class: 'btn-icon',
          type: 'button',
          'aria-label': 'Rimuovi lo schema',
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
        custom?.status === 'done' ? h('p', { class: 'val-meta' }, `${plural(custom.result.messages.length, 'messaggio', 'messaggi')} · ${formatMs(custom.result.durationMs)}`) : null,
        custom?.status === 'done' && custom.result.messages.length ? this.messageList(custom.result.messages) : null,
        h('button', { class: 'btn-link', type: 'button', onclick: () => this.schemaInput.click() }, 'Cambia schema'),
      );
    }
    mount(card, h('h2', { class: 'card-title' }, 'Validazione'), builtIn, customBlock);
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
      h('h2', { class: 'card-title' }, 'Report di conversione'),
      stats
        ? h(
            'div',
            { class: 'mini-stats' },
            [
              [stats.sequences, 'sequenze'],
              [stats.clips, 'clip'],
              [stats.media, 'media'],
              [stats.transitions, 'transizioni'],
              [stats.markers, 'marker'],
              [stats.skipped, 'omessi'],
            ].map(([n, l]) => h('span', {}, h('b', {}, String(n)), ` ${l}`)),
          )
        : null,
      issues.length
        ? h(
            'p',
            { class: 'val-meta' },
            [levels.error && plural(levels.error, 'errore', 'errori'), levels.warning && plural(levels.warning, 'avviso', 'avvisi'), levels.info && plural(levels.info, 'nota', 'note')].filter(Boolean).join(' · '),
          )
        : h('p', { class: 'val-meta' }, 'Nessuna segnalazione: tutto è stato convertito.'),
      issues.length ? list : null,
    );
  }

  // ───────────────────────── Azioni ─────────────────────────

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
      if (text) text.textContent = 'Copiato';
      if (icon) icon.innerHTML = icons.check;
      this.announce('XML copiato negli appunti.');
      setTimeout(() => {
        button.classList.remove('is-done');
        if (text) text.textContent = 'Copia';
        if (icon) icon.innerHTML = icons.copy;
      }, 1800);
    } else {
      this.announce('Copia non riuscita: il browser ha negato l’accesso agli appunti. Usa il download.');
      if (text) text.textContent = 'Non consentito';
      setTimeout(() => {
        if (text) text.textContent = 'Copia';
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
    this.announce(`Download di ${name} avviato.`);
  }

  private announce(message: string): void {
    this.live.textContent = '';
    requestAnimationFrame(() => (this.live.textContent = message));
  }

  private installGlobalDrop(): void {
    const overlay = h('div', { class: 'drop-overlay', 'aria-hidden': 'true' }, h('div', { class: 'drop-overlay-inner' }, h('div', { html: icons.upload }), 'Rilascia per convertire'));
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
      if (files.length > 1) this.announce('Puoi convertire un progetto alla volta: uso il primo file.');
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
