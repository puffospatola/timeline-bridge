import { convert, validateOutput, validateWithCustomSchema, schemaKindFromFileName } from '../src/core';
import type { ProjectModel } from '../src/core';
import { compileContentModel } from '../src/core/validation/engine';
import { loadSpec } from './helpers/load';
import { referenceProjectSpec } from './helpers/prprojBuilder';

let project: ProjectModel;
let fcpxml: string;
let xmeml: string;
beforeAll(async () => {
  project = (await loadSpec(referenceProjectSpec())).project;
  const id = project.sequences.find((s) => s.name === 'Montaggio di prova')!.id;
  fcpxml = convert(project, 'fcpxml', { sequenceIds: [id] }).xml;
  xmeml = convert(project, 'xmeml', { sequenceIds: [id] }).xml;
});

const errorsOf = (xml: string, format: 'xmeml' | 'fcpxml') => validateOutput(xml, format).messages.filter((m) => m.level === 'error');

describe('modelli di contenuto', () => {
  it('compila la sintassi DTD', () => {
    const rx = compileContentModel('note? spine metadata?');
    expect(rx.test('spine,')).toBe(true);
    expect(rx.test('note,spine,metadata,')).toBe(true);
    expect(rx.test('metadata,spine,')).toBe(false);
    expect(compileContentModel('(a | b)* c+').test('b,a,c,c,')).toBe(true);
    expect(compileContentModel('media-rep+ metadata?').test('')).toBe(false);
  });
});

describe('validatore FCPXML', () => {
  it('l\'output generato è valido', () => {
    const r = validateOutput(fcpxml, 'fcpxml');
    expect(r.wellFormed).toBe(true);
    expect(r.valid).toBe(true);
    expect(r.elementCount).toBeGreaterThan(20);
  });

  it('XML non ben formato', () => {
    const r = validateOutput(fcpxml.replace('</spine>', ''), 'fcpxml');
    expect(r.wellFormed).toBe(false);
    expect(r.valid).toBe(false);
  });

  it('riferimento a risorsa inesistente', () => {
    const errs = errorsOf(fcpxml.replace(/(<asset-clip ref=")r\d+/, '$1r999'), 'fcpxml');
    expect(errs.some((e) => e.message.includes('r999') && e.line !== undefined)).toBe(true);
  });

  it('tempo non valido e attributo obbligatorio mancante', () => {
    const errs = errorsOf(fcpxml.replace('duration="12s"', 'duration="12"').replace(/ value="Inizio"/, ''), 'fcpxml');
    expect(errs.some((e) => e.message.includes('tempo FCPXML'))).toBe(true);
    expect(errs.some((e) => e.message.includes('"value" mancante'))).toBe(true);
  });

  it('ordine dei figli errato (marker prima delle clip collegate)', () => {
    const doc = new DOMParser().parseFromString(fcpxml, 'application/xml');
    const clip = doc.querySelector('project spine')!.firstElementChild!;
    const marker = Array.from(clip.childNodes).find((c) => c.nodeName === 'marker')!;
    clip.insertBefore(marker, clip.firstChild);
    const errs = errorsOf(new XMLSerializer().serializeToString(doc), 'fcpxml');
    expect(errs.some((e) => e.message.startsWith('Contenuto non valido per <asset-clip>'))).toBe(true);
  });

  it('storyline non contigua ed elemento sconosciuto', () => {
    const broken = fcpxml.replace(/(<asset-clip ref="r\d+" offset=")4s"/, '$15s"').replace('<spine>', '<spine>\n<foo/>');
    const errs = errorsOf(broken, 'fcpxml');
    expect(errs.some((e) => e.message.includes('Storyline non contigua'))).toBe(true);
    expect(errs.some((e) => e.message.includes('<foo>'))).toBe(true);
  });

  it('ID duplicato', () => {
    const errs = errorsOf(fcpxml.replace(/<effect id="r\d+"/, '<effect id="r1"'), 'fcpxml');
    expect(errs.some((e) => e.message.includes('ID duplicato'))).toBe(true);
  });
});

describe('validatore XMEML', () => {
  it('l\'output generato è valido', () => {
    expect(validateOutput(xmeml, 'xmeml').messages).toEqual([]);
  });

  it('clip sovrapposte sulla stessa traccia', () => {
    const errs = errorsOf(xmeml.replace('<start>100</start>', '<start>90</start>'), 'xmeml');
    expect(errs.some((e) => e.message.includes('sovrappone'))).toBe(true);
  });

  it('file richiamato prima della definizione e link rotto', () => {
    const noDef = xmeml.replace(/<file id="file-1">[\s\S]*?<\/file>/, '<file id="file-1"/>');
    expect(errorsOf(noDef, 'xmeml').some((e) => e.message.includes('non ancora definito'))).toBe(true);
    const badLink = xmeml.replace(/<linkclipref>clipitem-1<\/linkclipref>/, '<linkclipref>clipitem-999</linkclipref>');
    expect(errorsOf(badLink, 'xmeml').some((e) => e.message.includes('clipitem-999'))).toBe(true);
  });

  it('valori booleani e interi', () => {
    const errs = errorsOf(xmeml.replace('<enabled>TRUE</enabled>', '<enabled>yes</enabled>').replace('<duration>300</duration>', '<duration>3.5</duration>'), 'xmeml');
    expect(errs.some((e) => e.message.includes('TRUE o FALSE'))).toBe(true);
    expect(errs.some((e) => e.message.includes('non è un intero'))).toBe(true);
  });
});

describe('schemi personalizzati (libxml2 in WebAssembly)', () => {
  const xsd = `<?xml version="1.0"?>
<xs:schema xmlns:xs="http://www.w3.org/2001/XMLSchema">
  <xs:element name="xmeml">
    <xs:complexType>
      <xs:sequence><xs:any processContents="skip" minOccurs="1" maxOccurs="unbounded"/></xs:sequence>
      <xs:attribute name="version" type="xs:integer" use="required"/>
    </xs:complexType>
  </xs:element>
</xs:schema>`;

  it('riconosce il tipo di schema', () => {
    expect(schemaKindFromFileName('FCPXMLv1_9.dtd', '')).toBe('dtd');
    expect(schemaKindFromFileName('schema.txt', '<xs:schema xmlns:xs="x">')).toBe('xsd');
    expect(schemaKindFromFileName('x.rng', '')).toBe('rng');
    expect(schemaKindFromFileName('x.txt', 'ciao')).toBeNull();
  });

  it('XSD: documento valido e non valido', async () => {
    const ok = await validateWithCustomSchema(xmeml, { fileName: 'xmeml.xsd', text: xsd, kind: 'xsd' });
    expect(ok.valid).toBe(true);
    const ko = await validateWithCustomSchema(xmeml.replace('<xmeml version="4">', '<xmeml version="quattro">'), { fileName: 'xmeml.xsd', text: xsd, kind: 'xsd' });
    expect(ko.valid).toBe(false);
    expect(ko.messages[0].line).toBe(3);
  });

  it('DTD con entità parametriche, ATTLIST e IDREF', async () => {
    const dtd = `<?xml version="1.0" encoding="UTF-8"?>
<!-- DTD di prova -->
<!ENTITY % tempo "offset CDATA #IMPLIED duration CDATA #REQUIRED">
<!ENTITY % clip "clip | gap">
<!ELEMENT timeline (risorse, (%clip;)*)>
<!ATTLIST timeline version CDATA #FIXED "2">
<!ELEMENT risorse (formato+)>
<!ELEMENT formato EMPTY>
<!ATTLIST formato id ID #REQUIRED tipo (hd|uhd) "hd">
<!ELEMENT clip (#PCDATA | nota)*>
<!ATTLIST clip ref IDREF #REQUIRED %tempo;>
<!ELEMENT gap EMPTY>
<!ATTLIST gap %tempo;>
<!ELEMENT nota (#PCDATA)>`;
    const schema = { fileName: 'timeline.dtd', text: dtd, kind: 'dtd' as const };
    const good = '<?xml version="1.0"?>\n<timeline version="2"><risorse><formato id="f1" tipo="uhd"/></risorse>\n<clip ref="f1" duration="2s">testo <nota>n</nota></clip><gap duration="1s"/></timeline>';
    expect((await validateWithCustomSchema(good, schema)).messages).toEqual([]);
    const bad = good.replace('tipo="uhd"', 'tipo="8k"').replace('ref="f1"', 'ref="f9"').replace('<gap duration="1s"/>', '<gap/><risorse/>').replace('version="2"', 'version="3"');
    const r = await validateWithCustomSchema(bad, schema);
    expect(r.valid).toBe(false);
    const text = r.messages.map((m) => m.message).join('\n');
    expect(text).toContain('"8k"');
    expect(text).toContain('"f9"');
    expect(text).toContain('"duration" mancante');
    expect(text).toContain('Contenuto non valido per <timeline>');
    expect(text).toContain('deve valere "2"');
    expect(r.messages.find((m) => m.message.includes('"f9"'))?.line).toBe(3);
  });

  it('DTD non valida', async () => {
    const r = await validateWithCustomSchema('<a/>', { fileName: 'x.dtd', text: '<!ELEMENT a (%nonce;)>', kind: 'dtd' });
    expect(r.valid).toBe(false);
    expect(r.messages[0].message).toContain('DTD non leggibile');
  });

  it('DTD semplice', async () => {
    const dtd = '<!ELEMENT nota (a, b?)>\n<!ELEMENT a (#PCDATA)>\n<!ELEMENT b (#PCDATA)>\n<!ATTLIST nota id ID #REQUIRED>';
    const ok = await validateWithCustomSchema('<?xml version="1.0"?>\n<nota id="n1"><a>x</a></nota>\n', { fileName: 'n.dtd', text: dtd, kind: 'dtd' });
    expect(ok.valid).toBe(true);
    const ko = await validateWithCustomSchema('<?xml version="1.0"?>\n<nota><b>y</b></nota>\n', { fileName: 'n.dtd', text: dtd, kind: 'dtd' });
    expect(ko.valid).toBe(false);
    expect(ko.messages.length).toBeGreaterThan(0);
  });
});
