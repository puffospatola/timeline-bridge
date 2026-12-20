import { el, escapeAttr, escapeText, leaf, pathToFileUrl, remapPath, serialize } from '../src/core/xml/writer';
import { checkWellFormed } from '../src/core/xml/parse';

describe('serializzatore XML', () => {
  it('esegue l\'escape e rimuove i caratteri non ammessi', () => {
    expect(escapeText('a < b & c > d')).toBe('a &lt; b &amp; c &gt; d');
    expect(escapeAttr('"x"\n')).toBe('&quot;x&quot;&#10;');
    expect(escapeText('ok\u0001\u0008')).toBe('ok');
    const xml = serialize(el('root', { a: 'x"y', skip: undefined }, [leaf('t', 'Titolo <1> & "2" \u0002'), el('e')]));
    expect(checkWellFormed(xml).ok).toBe(true);
    expect(xml).toContain('<t>Titolo &lt;1&gt; &amp; "2" </t>');
    expect(xml).not.toContain('skip');
  });

  it('converte percorsi in URL file', () => {
    expect(pathToFileUrl('/Volumes/Media/Progetto Demo/A001.mov', true)).toBe('file://localhost/Volumes/Media/Progetto%20Demo/A001.mov');
    expect(pathToFileUrl('/Users/x/Città (1).mov', false)).toBe('file:///Users/x/Citt%C3%A0%20%281%29.mov');
    expect(pathToFileUrl('C:\\Users\\Mario\\clip 1.mp4', true)).toBe('file://localhost/C:/Users/Mario/clip%201.mp4');
    expect(pathToFileUrl('\\\\nas\\video\\a.mov', false)).toBe('file://nas/video/a.mov');
  });

  it('rimappa i percorsi', () => {
    const rules = [{ from: 'D:\\Progetti', to: '/Volumes/Progetti' }];
    expect(remapPath('D:\\Progetti\\Spot\\a.mov', rules)).toBe('/Volumes/Progetti/Spot/a.mov');
    expect(remapPath('/altro/a.mov', rules)).toBe('/altro/a.mov');
  });
});
