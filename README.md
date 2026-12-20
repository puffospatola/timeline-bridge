# Timeline Bridge

A web app that converts **Adobe Premiere Pro projects (`.prproj`)** to **XMEML v4 (FCP7 XML)** and **FCPXML 1.9**, entirely in the browser: the file is never uploaded to a server.

## Getting started

Requires Node.js 22.18 or later.

```bash
npm install
npm start          # production build + server at http://localhost:4173
npm run dev        # development with live reload (http://localhost:5173)
npm test           # test suite (Vitest)
npm run typecheck  # TypeScript type check
npm run sample     # regenerates the sample project in public/sample
```

The `dist/` folder created by `npm run build` is a static site: you can publish it on any static host or serve it from an internal network.

## Features

- Upload with the file picker or by drag and drop (anywhere in the window), plus a sample project.
- Detection based on the content, not the extension: gzip-compressed projects or uncompressed XML, with specific messages for empty or damaged files, ZIP, After Effects, binary files, existing FCPXML/XMEML and other XML.
- Analysis: Premiere version, sequences (with their bins), frame rate, drop-frame, resolution, field order, start timecode, tracks, clips, media and markers, with a graphical preview of the timeline.
- Immediate conversion to XMEML or FCPXML for one or more sequences (nested ones are included automatically), with optional remapping of media paths.
- XML preview with syntax highlighting, line numbers and search. Only the visible lines are drawn, so it stays responsive with large files.
- Built-in validation for both formats, plus validation against your own schema: XSD and RelaxNG through libxml2 compiled to WebAssembly, DTD through the internal validator.
- Conversion report listing the adjustments and the skipped elements the app detects (see [What is not converted](#what-is-not-converted)).
- Copy to clipboard and download (`.xml`, or `.fcpxml` with an `.xml` alternative).
- Responsive interface with light and dark themes, and ⌘/Ctrl+O, S, F and Shift+C shortcuts.

## Architecture

```
src/
  core/                    interface-independent core (tested in Node)
    detect.ts              format detection and gzip decompression
    prproj/                reads the .prproj object graph → neutral model
    model.ts               project model (times in Premiere ticks, BigInt)
    time.ts                ticks, frames, drop-frame timecode, FCPXML rational times
    exporters/             one module per output format (xmeml.ts, fcpxml.ts)
    validation/            content-model engine, XMEML/FCPXML schemas, DTD, xmllint-wasm
    xml/                   XML serializer and parser
  ui/                      interface (TypeScript, no framework)
tests/                     unit and integration tests
scripts/generate-sample.ts regenerates public/sample/sample-project.prproj
fixtures/real/             kit for a manual check with Premiere (see below)
```

To add an output format, implement the `Exporter` interface (`src/core/exporters/types.ts`) and register it in `src/core/exporters/index.ts`; the interface then shows it automatically.

### Precision

Premiere measures time in ticks (254,016,000,000 per second); the values exceed 2^53 and are handled as BigInt. Frame conversions are exact; when a time does not fall on a frame it is rounded and reported.

## Conversion rules and sources

- **`.prproj` format**: there is no public specification. The structure was derived from the template projects shipped with Premiere Pro 2026 and 2027 (Standard, Broadcast, Social Media, including localized ones). The tests run on them when they are installed, and skip them otherwise.
- **FCPXML 1.9**: Apple's DTD (`FCPXMLv1_9.dtd`) and the Final Cut Pro documentation; the built-in validator reproduces its content models and attributes.
- **XMEML v4**: Apple's "Final Cut Pro XML Interchange Format" documentation; the validator checks structure, types and consistency (`file`/`link` references, overlaps, durations).

### What is not converted

| Element | What happens | Listed in the report |
| --- | --- | --- |
| Effects, color correction, keyframes | Dropped | No |
| Audio mix (volume, pan), audio effects | Dropped | No |
| Clip markers | Dropped | No |
| Adjustment layers, captions | Skipped | Yes |
| Essential Graphics | Become placeholder titles with the same name | Yes |

## Testing status

- **Real use**: a real Premiere Pro project has been converted and the result imported into ArtCraft.
- **Automated tests**: Adobe's template projects contain only graphics, so clips from files, linked audio, transitions, speed changes and nested sequences are tested on synthetic projects that replicate the real structure (`tests/helpers/prprojBuilder.ts`).
- **Not tested yet**: importing the generated files into Final Cut Pro or DaVinci Resolve.

### Manual check with Premiere

`fixtures/real/` contains test media (generated with ffmpeg) and `source-for-premiere.xml`. Import it into Premiere and save the project to get a real `.prproj` with clips, linked audio, a dissolve, a speed change and markers, then convert it with the app.

The paths in the XML file are generic: when you import it, Premiere will ask you to relink the media; choose `fixtures/real/media`. The `.prproj` you save will contain the real paths of your computer, so `.gitignore` keeps it out of the repository.

---

Independent tool, not affiliated with Adobe or Apple. Premiere Pro and Final Cut Pro are trademarks of their respective owners.
