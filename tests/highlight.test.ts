import { INITIAL_STATE, escapeHtml, highlightLine, lineStartStates } from '../src/ui/highlight';

const strip = (html: string) => html.replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');

describe('evidenziazione XML', () => {
  it('classifica tag, attributi, valori, testo ed entità', () => {
    const line = '<asset-clip ref="r2" name="A &amp; B">Testo &lt;x&gt;</asset-clip>';
    const { html, state } = highlightLine(line, INITIAL_STATE);
    expect(state).toEqual({ k: 'text' });
    expect(html).toContain('<span class="x-tag">asset-clip</span>');
    expect(html).toContain('<span class="x-attr">ref</span>');
    expect(html).toContain('<span class="x-value">&quot;r2&quot;</span>');
    expect(html).toContain('<span class="x-entity">&amp;lt;</span>');
    // Il testo mostrato coincide con l'originale (nessuna perdita, nessun HTML iniettato).
    expect(strip(html)).toBe(line);
  });

  it('non interpreta il contenuto come HTML', () => {
    const { html } = highlightLine('<name>&lt;script&gt;alert(1)&lt;/script&gt;</name>', INITIAL_STATE);
    expect(html).not.toContain('<script');
    expect(escapeHtml('<b>"x"</b>')).toBe('&lt;b&gt;&quot;x&quot;&lt;/b&gt;');
  });

  it('dichiarazioni e DOCTYPE', () => {
    expect(highlightLine('<?xml version="1.0" encoding="UTF-8"?>', INITIAL_STATE).html).toContain('x-decl');
    expect(highlightLine('<!DOCTYPE fcpxml>', INITIAL_STATE).html).toContain('x-decl');
  });

  it('mantiene lo stato su più righe (commenti, tag e valori spezzati)', () => {
    const lines = ['<a><!-- inizio', 'commento', 'fine --><b', '  x="1', '2">t</b></a>'];
    const states = lineStartStates(lines);
    expect(states.map((s) => s.k)).toEqual(['text', 'comment', 'comment', 'tag', 'tag']);
    expect(states[4]).toEqual({ k: 'tag', quote: '"' });
    expect(highlightLine(lines[1], states[1]).html).toBe('<span class="x-comment">commento</span>');
    for (let i = 0; i < lines.length; i++) expect(strip(highlightLine(lines[i], states[i]).html)).toBe(lines[i]);
  });
});
