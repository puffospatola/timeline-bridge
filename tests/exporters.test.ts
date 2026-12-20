import { convert, validateOutput } from '../src/core';
import type { ProjectModel } from '../src/core';
import { loadSpec } from './helpers/load';
import { referenceProjectSpec } from './helpers/prprojBuilder';

const parse = (xml: string) => new DOMParser().parseFromString(xml, 'application/xml');
const kids = (el: Element, tag?: string) => Array.from(el.children).filter((c) => !tag || c.tagName === tag);
const txt = (el: Element, tag: string) => kids(el, tag)[0]?.textContent ?? null;
const attrs = (el: Element) => Object.fromEntries(Array.from(el.attributes).map((a) => [a.name, a.value]));

let project: ProjectModel;
let mainId: string;
beforeAll(async () => {
  project = (await loadSpec(referenceProjectSpec())).project;
  mainId = project.sequences.find((s) => s.name === 'Sample edit')!.id;
});

describe('XMEML', () => {
  it('generates a complete, valid sequence', () => {
    const r = convert(project, 'xmeml', { sequenceIds: [mainId] });
    expect(r.fileName).toBe('Sample edit.xml');
    const report = validateOutput(r.xml, 'xmeml');
    expect(report.messages).toEqual([]);
    expect(r.xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE xmeml>')).toBe(true);

    const doc = parse(r.xml);
    const seq = doc.documentElement.firstElementChild!;
    expect(seq.tagName).toBe('sequence');
    expect(txt(seq, 'name')).toBe('Sample edit');
    expect(txt(seq, 'duration')).toBe('300');
    const timecode = kids(seq, 'timecode')[0];
    expect([txt(timecode, 'string'), txt(timecode, 'frame'), txt(timecode, 'displayformat')]).toEqual(['01:00:00:00', '90000', 'NDF']);

    const video = kids(kids(seq, 'media')[0], 'video')[0];
    const [v1, v2, v3] = kids(video, 'track');
    const v1Items = kids(v1).filter((c) => c.tagName !== 'enabled' && c.tagName !== 'locked');
    expect(v1Items.map((c) => c.tagName)).toEqual(['clipitem', 'transitionitem', 'clipitem', 'clipitem', 'generatoritem']);
    const range = (c: Element) => ['start', 'end', 'in', 'out'].map((t) => Number(txt(c, t)));
    expect(range(v1Items[0])).toEqual([0, 100, 25, 125]);
    expect(range(v1Items[2])).toEqual([100, 200, 50, 150]);
    // 200%: in/out in retimed time, with the Time Remap filter.
    expect(range(v1Items[3])).toEqual([200, 250, 63, 113]);
    expect(v1Items[3].querySelector('filter effect effectid')?.textContent).toBe('timeremap');
    expect(Array.from(v1Items[3].querySelectorAll('parameter')).find((p) => txt(p, 'parameterid') === 'speed')?.querySelector('value')?.textContent).toBe('200');
    expect(txt(v1Items[1], 'alignment')).toBe('center');
    expect([txt(v1Items[1], 'start'), txt(v1Items[1], 'end')]).toEqual(['94', '106']);
    expect(v1Items[4].querySelector('effect effectid')?.textContent).toBe('Text');

    // First use: full file definition; later uses: reference only.
    const file1 = kids(v1Items[0], 'file')[0];
    expect(txt(file1, 'pathurl')).toBe('file://localhost/Volumes/Media/Demo%20Project/A001_C001.mov');
    expect(txt(file1, 'duration')).toBe('300');
    expect(kids(v1Items[3], 'file')[0].children.length).toBe(0);
    expect(kids(v1Items[3], 'file')[0].getAttribute('id')).toBe(file1.getAttribute('id'));
    expect(txt(v1Items[0], 'pproTicksIn')).toBe(String(25n * 10160640000n));

    const [logo, disabled] = kids(v2, 'clipitem');
    expect(txt(logo, 'name')).toBe('logo.png');
    expect(txt(disabled, 'enabled')).toBe('FALSE');

    // Nested sequence defined inside the clip (single export).
    const nested = kids(v3, 'clipitem')[0];
    const inner = kids(nested, 'sequence')[0];
    expect(txt(inner, 'name')).toBe('Insert');

    // Audio linked to the video with <link>.
    const audio = kids(kids(seq, 'media')[0], 'audio')[0];
    const a1 = kids(audio, 'track')[0];
    const a001Audio = kids(a1, 'clipitem')[0];
    expect(a001Audio.querySelector('sourcetrack trackindex')?.textContent).toBe('1');
    const linkRefs = Array.from(a001Audio.querySelectorAll('link linkclipref')).map((l) => l.textContent);
    expect(linkRefs).toContain(v1Items[0].getAttribute('id'));
    expect(linkRefs).toContain(a001Audio.getAttribute('id'));

    const markers = kids(seq, 'marker');
    expect(markers.map((m) => [txt(m, 'name'), txt(m, 'in'), txt(m, 'out')])).toEqual([
      ['Start', '25', '-1'],
      ['End', '150', '175'],
      ['Chapter 1', '200', '-1'],
    ]);
  });

  it('several sequences: project with nested ones defined first', () => {
    const r = convert(project, 'xmeml', { sequenceIds: project.sequences.map((s) => s.id).reverse() });
    expect(validateOutput(r.xml, 'xmeml').valid).toBe(true);
    const doc = parse(r.xml);
    const children = doc.querySelector('xmeml > project > children')!;
    expect(kids(children, 'sequence').map((s) => txt(s, 'name'))).toEqual(['Insert', 'Sample edit']);
    // In the container, the nested sequence is only referenced.
    const nestedRef = doc.querySelector('clipitem > sequence')!;
    expect(nestedRef.children.length).toBe(0);
    expect(r.fileName).toBe('Test project.xml');
  });
});

describe('FCPXML 1.9', () => {
  it('primary storyline, connected clips, transition, markers', () => {
    const r = convert(project, 'fcpxml', { sequenceIds: [mainId] });
    expect(r.fileName).toBe('Sample edit.fcpxml');
    const report = validateOutput(r.xml, 'fcpxml');
    expect(report.messages).toEqual([]);

    const doc = parse(r.xml);
    expect(doc.documentElement.getAttribute('version')).toBe('1.9');
    const formats = Array.from(doc.querySelectorAll('resources > format'));
    expect(attrs(formats[0])).toMatchObject({ name: 'FFVideoFormat1080p25', frameDuration: '1/25s', width: '1920', height: '1080' });
    const assets = Array.from(doc.querySelectorAll('resources > asset'));
    const a001 = assets.find((a) => a.getAttribute('name') === 'A001_C001')!;
    expect(attrs(a001)).toMatchObject({ start: '0s', duration: '12s', hasVideo: '1', hasAudio: '1', audioRate: '48000', audioChannels: '2' });
    expect(a001.querySelector('media-rep')?.getAttribute('src')).toBe('file:///Volumes/Media/Demo%20Project/A001_C001.mov');
    const still = assets.find((a) => a.getAttribute('name') === 'logo')!;
    expect(still.getAttribute('duration')).toBe('0s');

    const project_ = doc.querySelector('library > event > project')!;
    expect(project_.getAttribute('name')).toBe('Sample edit');
    const sequence = project_.querySelector('sequence')!;
    expect(attrs(sequence)).toMatchObject({ duration: '12s', tcStart: '3600s', tcFormat: 'NDF', audioRate: '48k' });

    const spine = kids(sequence.querySelector('spine')!);
    expect(spine.map((e) => e.tagName)).toEqual(['asset-clip', 'transition', 'asset-clip', 'asset-clip', 'gap', 'title']);
    const [c1, tr, c2, c3, gap, title] = spine;
    expect(attrs(c1)).toMatchObject({ offset: '0s', start: '1s', duration: '4s', name: 'A001_C001.mov' });
    expect(c1.hasAttribute('srcEnable')).toBe(false); // linked audio merged into the clip
    expect(attrs(tr)).toMatchObject({ name: 'Cross Dissolve', offset: '94/25s', duration: '12/25s' });
    expect(attrs(c2)).toMatchObject({ offset: '4s', start: '2s', duration: '4s' });
    expect(attrs(c3)).toMatchObject({ offset: '8s', start: '63/25s', duration: '2s' });
    expect(Array.from(c3.querySelectorAll('timeMap > timept')).map((p) => [p.getAttribute('time'), p.getAttribute('value')])).toEqual([
      ['0s', '0s'],
      ['6s', '12s'],
    ]);
    expect(attrs(gap)).toMatchObject({ offset: '10s', duration: '10/25s' });
    expect(attrs(title)).toMatchObject({ offset: '260/25s', duration: '40/25s', name: 'End title' });

    // Connected clips: offset in the local time of the parent clip.
    const c1Kids = kids(c1);
    expect(c1Kids.map((k) => [k.tagName, k.getAttribute('lane'), k.getAttribute('offset') ?? k.getAttribute('start')])).toEqual([
      ['asset-clip', '-2', '1s'], // music
      ['video', '1', '3s'], // logo
      ['marker', null, '2s'],
    ]);
    const c2Kids = kids(c2);
    const disabled = c2Kids.find((k) => k.getAttribute('lane') === '1')!;
    expect(attrs(disabled)).toMatchObject({ offset: '5s', enabled: '0', srcEnable: 'video' });
    const refClip = c2Kids.find((k) => k.tagName === 'ref-clip')!;
    expect(attrs(refClip)).toMatchObject({ lane: '2', offset: '70/25s', duration: '2s' });
    expect(c2Kids.find((k) => k.tagName === 'marker')?.getAttribute('note')).toBe('Marker with duration');
    expect(kids(c3).find((k) => k.tagName === 'chapter-marker')?.getAttribute('value')).toBe('Chapter 1');

    // Nested sequence as a compound clip.
    const media = doc.querySelector(`resources > media[id="${refClip.getAttribute('ref')}"]`)!;
    expect(media.getAttribute('name')).toBe('Insert');
    expect(media.querySelector('sequence')?.getAttribute('tcStart')).toBe('0s');

    expect(r.stats).toMatchObject({ transitions: 1, markers: 3 });
    expect(r.issues.some((i) => i.code === 'GRAPHIC_PLACEHOLDER')).toBe(true);
  });

  it('NTSC and interlaced rates', async () => {
    const spec = referenceProjectSpec();
    const main = spec.sequences[1];
    main.rate = { num: 30000, den: 1001 };
    main.displayFormat = 102;
    main.fieldType = 1;
    main.zeroPointFrames = 107892;
    const { project: p } = await loadSpec(spec);
    const seq = p.sequences.find((s) => s.name === 'Sample edit')!;
    const r = convert(p, 'fcpxml', { sequenceIds: [seq.id] });
    expect(validateOutput(r.xml, 'fcpxml').errorCount).toBe(0);
    const doc = parse(r.xml);
    const format = doc.querySelector(`format[id="${doc.querySelector('project sequence')!.getAttribute('format')}"]`)!;
    expect(attrs(format)).toMatchObject({ name: 'FFVideoFormat1080i5994', frameDuration: '1001/30000s', fieldOrder: 'upper first' });
    expect(doc.querySelector('project sequence')!.getAttribute('tcFormat')).toBe('DF');
    expect(doc.querySelector('project sequence')!.getAttribute('tcStart')).toBe('107999892/30000s');

    const x = convert(p, 'xmeml', { sequenceIds: [seq.id] });
    expect(validateOutput(x.xml, 'xmeml').errorCount).toBe(0);
    expect(x.xml).toContain('<string>01:00:00;00</string>');
    expect(x.xml).toContain('<fielddominance>upper</fielddominance>');
  });

  it('remaps media paths', () => {
    const r = convert(project, 'fcpxml', { sequenceIds: [mainId], pathMapping: [{ from: '/Volumes/Media', to: 'D:\\Archive' }] });
    expect(r.xml).toContain('src="file:///D:/Archive/Demo%20Project/A001_C001.mov"');
  });
});
