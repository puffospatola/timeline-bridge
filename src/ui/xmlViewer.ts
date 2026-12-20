/**
 * Visualizzatore XML con numeri di riga ed evidenziazione della sintassi.
 * Disegna solo le righe visibili: resta fluido anche con decine di
 * migliaia di righe.
 */
import { type LexState, highlightLine, lineStartStates } from './highlight';

const OVERSCAN = 30;

export interface SearchState {
  query: string;
  matches: number[];
  index: number;
}

export class XmlViewer {
  readonly element: HTMLElement;
  private readonly sizer: HTMLElement;
  private readonly rows: HTMLElement;
  private lines: string[] = [];
  private states: LexState[] = [];
  private lineHeight = 20;
  private gutterChars = 3;
  private first = -1;
  private last = -1;
  private targetLine = -1;
  private matchSet = new Set<number>();
  private currentMatch = -1;
  private frame = 0;

  constructor() {
    this.element = document.createElement('div');
    this.element.className = 'xml-viewer';
    this.element.tabIndex = 0;
    this.element.setAttribute('role', 'region');
    this.element.setAttribute('aria-label', 'Anteprima XML');
    this.sizer = document.createElement('div');
    this.sizer.className = 'xml-sizer';
    this.rows = document.createElement('div');
    this.rows.className = 'xml-rows';
    this.sizer.appendChild(this.rows);
    this.element.appendChild(this.sizer);
    this.element.addEventListener('scroll', () => this.schedule(), { passive: true });
    new ResizeObserver(() => this.schedule()).observe(this.element);
  }

  get lineCount(): number {
    return this.lines.length;
  }

  setText(text: string): void {
    const keepTop = this.element.scrollTop;
    this.lines = text.replace(/\n$/, '').split('\n');
    this.states = lineStartStates(this.lines);
    this.gutterChars = Math.max(3, String(this.lines.length).length);
    const longest = this.lines.reduce((mx, l) => Math.max(mx, l.replace(/\t/g, '  ').length), 0);
    this.lineHeight = parseFloat(getComputedStyle(this.element).getPropertyValue('--xml-line')) || 20;
    this.element.style.setProperty('--gutter', `${this.gutterChars + 2}ch`);
    this.sizer.style.height = `${this.lines.length * this.lineHeight}px`;
    this.sizer.style.minWidth = `calc(${longest + 4}ch + var(--gutter))`;
    this.targetLine = -1;
    this.matchSet.clear();
    this.currentMatch = -1;
    this.first = this.last = -1;
    this.element.scrollTop = Math.min(keepTop, this.lines.length * this.lineHeight);
    this.render(true);
  }

  /** Porta in vista una riga (1-based) e la evidenzia. */
  scrollToLine(line: number, flash = true): void {
    const idx = Math.max(0, Math.min(this.lines.length - 1, line - 1));
    const top = idx * this.lineHeight;
    const view = this.element.clientHeight;
    if (top < this.element.scrollTop || top > this.element.scrollTop + view - this.lineHeight * 2) {
      this.element.scrollTop = Math.max(0, top - view / 3);
    }
    if (flash) this.targetLine = idx;
    this.render(true);
  }

  /** Cerca testo (senza distinzione maiuscole/minuscole) e restituisce le righe trovate. */
  search(query: string): number[] {
    this.matchSet.clear();
    this.currentMatch = -1;
    const found: number[] = [];
    const q = query.trim().toLowerCase();
    if (q) {
      for (let i = 0; i < this.lines.length; i++) {
        if (this.lines[i].toLowerCase().includes(q)) {
          found.push(i + 1);
          this.matchSet.add(i);
        }
      }
    }
    this.render(true);
    return found;
  }

  focusMatch(line: number): void {
    this.currentMatch = line - 1;
    this.scrollToLine(line, false);
  }

  private schedule(): void {
    if (this.frame) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      this.render(false);
    });
  }

  private render(force: boolean): void {
    const lh = this.lineHeight;
    const top = this.element.scrollTop;
    const height = this.element.clientHeight || 600;
    const first = Math.max(0, Math.floor(top / lh) - OVERSCAN);
    const last = Math.min(this.lines.length, Math.ceil((top + height) / lh) + OVERSCAN);
    if (!force && first === this.first && last === this.last) return;
    this.first = first;
    this.last = last;
    let html = '';
    for (let i = first; i < last; i++) {
      const { html: code } = highlightLine(this.lines[i], this.states[i]);
      const cls = ['xml-row'];
      if (i === this.targetLine) cls.push('is-target');
      if (this.matchSet.has(i)) cls.push(i === this.currentMatch ? 'is-match is-current' : 'is-match');
      html += `<div class="${cls.join(' ')}"><span class="xml-ln">${i + 1}</span><span class="xml-code">${code || ' '}</span></div>`;
    }
    this.rows.style.transform = `translateY(${first * lh}px)`;
    this.rows.innerHTML = html;
  }
}
