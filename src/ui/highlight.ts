/**
 * Evidenziazione della sintassi XML riga per riga.
 * Lo stato (dentro un commento, un tag, un valore…) passa da una riga
 * all'altra, quindi funziona anche su costrutti che occupano più righe
 * e permette di disegnare solo le righe visibili.
 */

export type LexState =
  | { k: 'text' }
  | { k: 'comment' }
  | { k: 'cdata' }
  | { k: 'decl' } // <!DOCTYPE …> o <?xml … ?>
  | { k: 'tag'; quote: '' | '"' | "'" };

export const INITIAL_STATE: LexState = { k: 'text' };

export function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

const span = (cls: string, text: string) => (text ? `<span class="x-${cls}">${escapeHtml(text)}</span>` : '');

/** Testo con le entità evidenziate. */
function textHtml(text: string): string {
  let out = '';
  let last = 0;
  const re = /&(?:[a-zA-Z][\w.-]*|#\d+|#x[0-9a-fA-F]+);/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    out += span('text', text.slice(last, m.index)) + span('entity', m[0]);
    last = re.lastIndex;
  }
  return out + span('text', text.slice(last));
}

/** Evidenzia una riga; restituisce l'HTML e lo stato alla fine della riga. */
export function highlightLine(line: string, state: LexState): { html: string; state: LexState } {
  let html = '';
  let i = 0;
  let st: LexState = state;
  const n = line.length;

  while (i < n) {
    if (st.k === 'comment' || st.k === 'cdata' || st.k === 'decl') {
      const close = st.k === 'comment' ? '-->' : st.k === 'cdata' ? ']]>' : '>';
      const end = line.indexOf(close, i);
      const stop = end < 0 ? n : end + close.length;
      html += span(st.k === 'decl' ? 'decl' : st.k, line.slice(i, stop));
      i = stop;
      if (end >= 0) st = { k: 'text' };
      continue;
    }

    if (st.k === 'tag') {
      if (st.quote) {
        const end = line.indexOf(st.quote, i);
        const stop = end < 0 ? n : end + 1;
        html += span('value', line.slice(i, stop));
        i = stop;
        if (end >= 0) st = { k: 'tag', quote: '' };
        continue;
      }
      const rest = line.slice(i);
      let m: RegExpExecArray | null;
      if ((m = /^\s+/.exec(rest))) {
        html += m[0];
        i += m[0].length;
      } else if ((m = /^\/?>/.exec(rest))) {
        html += span('punct', m[0]);
        i += m[0].length;
        st = { k: 'text' };
      } else if ((m = /^([^\s=/>"']+)/.exec(rest))) {
        html += span('attr', m[1]);
        i += m[1].length;
      } else if ((m = /^=/.exec(rest))) {
        html += span('punct', '=');
        i += 1;
      } else if (rest[0] === '"' || rest[0] === "'") {
        const q = rest[0] as '"' | "'";
        const end = line.indexOf(q, i + 1);
        const stop = end < 0 ? n : end + 1;
        html += span('value', line.slice(i, stop));
        i = stop;
        if (end < 0) st = { k: 'tag', quote: q };
      } else {
        html += escapeHtml(rest[0]);
        i += 1;
      }
      continue;
    }

    // Testo
    const lt = line.indexOf('<', i);
    if (lt < 0) {
      html += textHtml(line.slice(i));
      break;
    }
    html += textHtml(line.slice(i, lt));
    i = lt;
    if (line.startsWith('<!--', i)) {
      st = { k: 'comment' };
    } else if (line.startsWith('<![CDATA[', i)) {
      st = { k: 'cdata' };
    } else if (line.startsWith('<!', i) || line.startsWith('<?', i)) {
      st = { k: 'decl' };
    } else {
      const m = /^<\/?([^\s/>]*)/.exec(line.slice(i))!;
      const prefix = m[0].length - m[1].length;
      html += span('punct', m[0].slice(0, prefix)) + span('tag', m[1]);
      i += m[0].length;
      st = { k: 'tag', quote: '' };
    }
  }
  return { html, state: st };
}

/** Stato all'inizio di ciascuna riga (calcolato una sola volta per documento). */
export function lineStartStates(lines: readonly string[]): LexState[] {
  const states: LexState[] = new Array(lines.length);
  let st = INITIAL_STATE;
  for (let i = 0; i < lines.length; i++) {
    states[i] = st;
    st = scanState(lines[i], st);
  }
  return states;
}

/** Come highlightLine, ma calcola solo lo stato finale (veloce). */
function scanState(line: string, state: LexState): LexState {
  // Caso comune: riga che contiene solo tag completi e testo.
  if (state.k === 'text' && !line.includes('<!') && !line.includes('<?') && !/["']/.test(line)) {
    const lt = line.lastIndexOf('<');
    return lt < 0 || line.indexOf('>', lt) >= 0 ? state : { k: 'tag', quote: '' };
  }
  return highlightLine(line, state).state;
}
