/**
 * Line-by-line XML syntax highlighting.
 * The state (inside a comment, a tag, a value…) carries over from one line
 * to the next, so constructs spanning several lines work too and only the
 * visible lines need to be drawn.
 */

export type LexState =
  | { k: 'text' }
  | { k: 'comment' }
  | { k: 'cdata' }
  | { k: 'decl' } // <!DOCTYPE …> or <?xml … ?>
  | { k: 'tag'; quote: '' | '"' | "'" };

export const INITIAL_STATE: LexState = { k: 'text' };

export function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

const span = (cls: string, text: string) => (text ? `<span class="x-${cls}">${escapeHtml(text)}</span>` : '');

/** Text with its entities highlighted. */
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

/** Highlights a line; returns the HTML and the state at the end of the line. */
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

    // Text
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

/** State at the start of each line (computed once per document). */
export function lineStartStates(lines: readonly string[]): LexState[] {
  const states: LexState[] = new Array(lines.length);
  let st = INITIAL_STATE;
  for (let i = 0; i < lines.length; i++) {
    states[i] = st;
    st = scanState(lines[i], st);
  }
  return states;
}

/** Like highlightLine, but computes only the final state (fast). */
function scanState(line: string, state: LexState): LexState {
  // Common case: a line with only complete tags and text.
  if (state.k === 'text' && !line.includes('<!') && !line.includes('<?') && !/["']/.test(line)) {
    const lt = line.lastIndexOf('<');
    return lt < 0 || line.indexOf('>', lt) >= 0 ? state : { k: 'tag', quote: '' };
  }
  return highlightLine(line, state).state;
}
