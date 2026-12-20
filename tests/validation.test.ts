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
  const id = project.sequences.find((s) => s.name === 'Sample edit')!.id;
  fcpxml = convert(project, 'fcpxml', { sequenceIds: [id] }).xml;
  xmeml = convert(project, 'xmeml', { sequenceIds: [id] }).xml;
});

const errorsOf = (xml: string, format: 'xmeml' | 'fcpxml') => validateOutput(xml, format).messages.filter((m) => m.level === 'error');

describe('content models', () => {
  it('compiles DTD syntax', () => {
    const rx = compileContentModel('note? spine metadata?');
    expect(rx.test('spine,')).toBe(true);
    expect(rx.test('note,spine,metadata,')).toBe(true);
    expect(rx.test('metadata,spine,')).toBe(false);
    expect(compileContentModel('(a | b)* c+').test('b,a,c,c,')).toBe(true);
    expect(compileContentModel('media-rep+ metadata?').test('')).toBe(false);
  });
});

describe('FCPXML validator', () => {
  it('the generated output is valid', () => {
    const r = validateOutput(fcpxml, 'fcpxml');
    expect(r.wellFormed).toBe(true);
    expect(r.valid).toBe(true);
    expect(r.elementCount).toBeGreaterThan(20);
  });

  it('malformed XML', () => {
    const r = validateOutput(fcpxml.replace('</spine>', ''), 'fcpxml');
    expect(r.wellFormed).toBe(false);
    expect(r.valid).toBe(false);
  });

  it('reference to a missing resource', () => {
    const errs = errorsOf(fcpxml.replace(/(<asset-clip ref=")r\d+/, '$1r999'), 'fcpxml');
    expect(errs.some((e) => e.message.includes('r999') && e.line !== undefined)).toBe(true);
  });

  it('invalid time and missing required attribute', () => {
    const errs = errorsOf(fcpxml.replace('duration="12s"', 'duration="12"').replace(/ value="Start"/, ''), 'fcpxml');
    expect(errs.some((e) => e.message.includes('valid FCPXML time'))).toBe(true);
    expect(errs.some((e) => e.message.includes('"value" is missing'))).toBe(true);
  });

  it('wrong child order (marker before connected clips)', () => {
    const doc = new DOMParser().parseFromString(fcpxml, 'application/xml');
    const clip = doc.querySelector('project spine')!.firstElementChild!;
    const marker = Array.from(clip.childNodes).find((c) => c.nodeName === 'marker')!;
    clip.insertBefore(marker, clip.firstChild);
    const errs = errorsOf(new XMLSerializer().serializeToString(doc), 'fcpxml');
    expect(errs.some((e) => e.message.startsWith('Invalid content for <asset-clip>'))).toBe(true);
  });

  it('non-contiguous storyline and unknown element', () => {
    const broken = fcpxml.replace(/(<asset-clip ref="r\d+" offset=")4s"/, '$15s"').replace('<spine>', '<spine>\n<foo/>');
    const errs = errorsOf(broken, 'fcpxml');
    expect(errs.some((e) => e.message.includes('Storyline is not contiguous'))).toBe(true);
    expect(errs.some((e) => e.message.includes('<foo>'))).toBe(true);
  });

  it('duplicate ID', () => {
    const errs = errorsOf(fcpxml.replace(/<effect id="r\d+"/, '<effect id="r1"'), 'fcpxml');
    expect(errs.some((e) => e.message.includes('Duplicate ID'))).toBe(true);
  });
});

describe('XMEML validator', () => {
  it('the generated output is valid', () => {
    expect(validateOutput(xmeml, 'xmeml').messages).toEqual([]);
  });

  it('overlapping clips on the same track', () => {
    const errs = errorsOf(xmeml.replace('<start>100</start>', '<start>90</start>'), 'xmeml');
    expect(errs.some((e) => e.message.includes('overlaps'))).toBe(true);
  });

  it('file referenced before its definition and broken link', () => {
    const noDef = xmeml.replace(/<file id="file-1">[\s\S]*?<\/file>/, '<file id="file-1"/>');
    expect(errorsOf(noDef, 'xmeml').some((e) => e.message.includes('not defined yet'))).toBe(true);
    const badLink = xmeml.replace(/<linkclipref>clipitem-1<\/linkclipref>/, '<linkclipref>clipitem-999</linkclipref>');
    expect(errorsOf(badLink, 'xmeml').some((e) => e.message.includes('clipitem-999'))).toBe(true);
  });

  it('boolean and integer values', () => {
    const errs = errorsOf(xmeml.replace('<enabled>TRUE</enabled>', '<enabled>yes</enabled>').replace('<duration>300</duration>', '<duration>3.5</duration>'), 'xmeml');
    expect(errs.some((e) => e.message.includes('TRUE or FALSE'))).toBe(true);
    expect(errs.some((e) => e.message.includes('is not an integer'))).toBe(true);
  });
});

describe('custom schemas (libxml2 in WebAssembly)', () => {
  const xsd = `<?xml version="1.0"?>
<xs:schema xmlns:xs="http://www.w3.org/2001/XMLSchema">
  <xs:element name="xmeml">
    <xs:complexType>
      <xs:sequence><xs:any processContents="skip" minOccurs="1" maxOccurs="unbounded"/></xs:sequence>
      <xs:attribute name="version" type="xs:integer" use="required"/>
    </xs:complexType>
  </xs:element>
</xs:schema>`;

  it('detects the schema type', () => {
    expect(schemaKindFromFileName('FCPXMLv1_9.dtd', '')).toBe('dtd');
    expect(schemaKindFromFileName('schema.txt', '<xs:schema xmlns:xs="x">')).toBe('xsd');
    expect(schemaKindFromFileName('x.rng', '')).toBe('rng');
    expect(schemaKindFromFileName('x.txt', 'hello')).toBeNull();
  });

  it('XSD: valid and invalid documents', async () => {
    const ok = await validateWithCustomSchema(xmeml, { fileName: 'xmeml.xsd', text: xsd, kind: 'xsd' });
    expect(ok.valid).toBe(true);
    const ko = await validateWithCustomSchema(xmeml.replace('<xmeml version="4">', '<xmeml version="four">'), { fileName: 'xmeml.xsd', text: xsd, kind: 'xsd' });
    expect(ko.valid).toBe(false);
    expect(ko.messages[0].line).toBe(3);
  });

  it('DTD with parameter entities, ATTLIST and IDREF', async () => {
    const dtd = `<?xml version="1.0" encoding="UTF-8"?>
<!-- Test DTD -->
<!ENTITY % timing "offset CDATA #IMPLIED duration CDATA #REQUIRED">
<!ENTITY % clip "clip | gap">
<!ELEMENT timeline (resources, (%clip;)*)>
<!ATTLIST timeline version CDATA #FIXED "2">
<!ELEMENT resources (format+)>
<!ELEMENT format EMPTY>
<!ATTLIST format id ID #REQUIRED type (hd|uhd) "hd">
<!ELEMENT clip (#PCDATA | note)*>
<!ATTLIST clip ref IDREF #REQUIRED %timing;>
<!ELEMENT gap EMPTY>
<!ATTLIST gap %timing;>
<!ELEMENT note (#PCDATA)>`;
    const schema = { fileName: 'timeline.dtd', text: dtd, kind: 'dtd' as const };
    const good = '<?xml version="1.0"?>\n<timeline version="2"><resources><format id="f1" type="uhd"/></resources>\n<clip ref="f1" duration="2s">text <note>n</note></clip><gap duration="1s"/></timeline>';
    expect((await validateWithCustomSchema(good, schema)).messages).toEqual([]);
    const bad = good.replace('type="uhd"', 'type="8k"').replace('ref="f1"', 'ref="f9"').replace('<gap duration="1s"/>', '<gap/><resources/>').replace('version="2"', 'version="3"');
    const r = await validateWithCustomSchema(bad, schema);
    expect(r.valid).toBe(false);
    const text = r.messages.map((m) => m.message).join('\n');
    expect(text).toContain('"8k"');
    expect(text).toContain('"f9"');
    expect(text).toContain('"duration" is missing');
    expect(text).toContain('Invalid content for <timeline>');
    expect(text).toContain('must be "2"');
    expect(r.messages.find((m) => m.message.includes('"f9"'))?.line).toBe(3);
  });

  it('invalid DTD', async () => {
    const r = await validateWithCustomSchema('<a/>', { fileName: 'x.dtd', text: '<!ELEMENT a (%nonce;)>', kind: 'dtd' });
    expect(r.valid).toBe(false);
    expect(r.messages[0].message).toContain('DTD could not be read');
  });

  it('simple DTD', async () => {
    const dtd = '<!ELEMENT note (a, b?)>\n<!ELEMENT a (#PCDATA)>\n<!ELEMENT b (#PCDATA)>\n<!ATTLIST note id ID #REQUIRED>';
    const ok = await validateWithCustomSchema('<?xml version="1.0"?>\n<note id="n1"><a>x</a></note>\n', { fileName: 'n.dtd', text: dtd, kind: 'dtd' });
    expect(ok.valid).toBe(true);
    const ko = await validateWithCustomSchema('<?xml version="1.0"?>\n<note><b>y</b></note>\n', { fileName: 'n.dtd', text: dtd, kind: 'dtd' });
    expect(ko.valid).toBe(false);
    expect(ko.messages.length).toBeGreaterThan(0);
  });
});
