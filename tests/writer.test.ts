import { el, escapeAttr, escapeText, leaf, pathToFileUrl, remapPath, serialize } from '../src/core/xml/writer';
import { checkWellFormed } from '../src/core/xml/parse';

describe('XML serializer', () => {
  it('escapes text and removes disallowed characters', () => {
    expect(escapeText('a < b & c > d')).toBe('a &lt; b &amp; c &gt; d');
    expect(escapeAttr('"x"\n')).toBe('&quot;x&quot;&#10;');
    expect(escapeText('ok\u0001\u0008')).toBe('ok');
    const xml = serialize(el('root', { a: 'x"y', skip: undefined }, [leaf('t', 'Title <1> & "2" \u0002'), el('e')]));
    expect(checkWellFormed(xml).ok).toBe(true);
    expect(xml).toContain('<t>Title &lt;1&gt; &amp; "2" </t>');
    expect(xml).not.toContain('skip');
  });

  it('converts paths to file URLs', () => {
    expect(pathToFileUrl('/Volumes/Media/Demo Project/A001.mov', true)).toBe('file://localhost/Volumes/Media/Demo%20Project/A001.mov');
    expect(pathToFileUrl('/Users/x/Café (1).mov', false)).toBe('file:///Users/x/Caf%C3%A9%20%281%29.mov');
    expect(pathToFileUrl('C:\\Users\\Alex\\clip 1.mp4', true)).toBe('file://localhost/C:/Users/Alex/clip%201.mp4');
    expect(pathToFileUrl('\\\\nas\\video\\a.mov', false)).toBe('file://nas/video/a.mov');
  });

  it('remaps paths', () => {
    const rules = [{ from: 'D:\\Projects', to: '/Volumes/Projects' }];
    expect(remapPath('D:\\Projects\\Spot\\a.mov', rules)).toBe('/Volumes/Projects/Spot/a.mov');
    expect(remapPath('/other/a.mov', rules)).toBe('/other/a.mov');
  });
});
