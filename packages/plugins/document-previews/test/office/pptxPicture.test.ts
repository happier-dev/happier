import { readFileSync } from 'node:fs';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';

import { DocumentArchive } from '../../src/archive.js';
import { descendants, element, parseXml } from '../../src/formats/xml.js';
import { inspectPptx } from '../../src/office/pptx.js';
import { inspectPptxPicture, replacePptxPicture, type PptxPicturePlace } from '../../src/office/pptxPicture.js';

const slide1 = 'ppt/slides/slide1.xml';
const slide2 = 'ppt/slides/slide2.xml';
const slideRels = 'ppt/slides/_rels/slide1.xml.rels';
const types = '[Content_Types].xml';
const oldPart = 'ppt/media/image1.jpg';
const target = { format: 'pptx', slide: 0, shapeId: 'slide:0:256:shape:1' } as const;

function fixture(name: string) {
    return new Uint8Array(readFileSync(new URL('./fixtures/' + name, import.meta.url)));
}

const replacement = fixture('new.png');
const oldImage = fixture('old.jpg');

function edit(name: string, place: PptxPicturePlace = target, image = replacement) {
    return replacePptxPicture({ bytes: fixture(name + '.pptx'), place, image: { bytes: image } });
}

function repackage(name: string, change: (parts: Record<string, Uint8Array>) => void) {
    const parts = unzipSync(fixture(name + '.pptx'));
    change(parts);
    return zipSync(parts);
}

function pictureXml(parts: Record<string, Uint8Array>, part = slide1, index = 0) {
    return [...descendants(parseXml(strFromU8(parts[part]!)), 'pic')][index]!;
}

function expectUnchangedMembers(original: Uint8Array, output: Uint8Array, exceptions: string[]) {
    function records(bytes: Uint8Array) {
        const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        return new DocumentArchive(bytes).entries
            .filter(entry => !exceptions.includes(entry.name))
            .map(entry => {
                const end = entry.offset + 30 + view.getUint16(entry.offset + 26, true)
                    + view.getUint16(entry.offset + 28, true) + entry.compressedSize;
                return [entry.name, bytes.subarray(entry.offset, end)];
            });
    }
    expect(records(output)).toEqual(records(original));
}

describe('PowerPoint picture edits', () => {
    it.each([
        ['a', 'slide:0:256:shape:1'],
        ['c', 'slide:0:256:shape:1'],
        ['d-group', 'slide:0:256:shape:1.0'],
    ])('removes the detached JPEG from %s and preserves untouched ZIP members', async (name, shapeId) => {
        const place = { ...target, shapeId };
        const beforeBytes = fixture(name + '.pptx');
        const result = await edit(name, place);
        const parts = unzipSync(result.bytes);
        expect(result.before.image).toEqual({ part: oldPart, bytes: oldImage, contentType: 'image/jpeg' });
        expect(result.after.image).toMatchObject({ bytes: replacement, contentType: 'image/png' });
        expect(result.after.description).toBe(result.before.description);
        expect(result.notices).toEqual([]);
        expect(parts[oldPart]).toBeUndefined();
        expect(Object.values(parts).some(bytes => Buffer.from(bytes).equals(oldImage))).toBe(false);
        expect(strFromU8(parts[types]!)).toContain('image/png');
        expect(await inspectPptxPicture({ bytes: result.bytes, place })).toMatchObject({
            replaceable: true, image: result.after.image, description: result.before.description,
        });
        expectUnchangedMembers(beforeBytes, result.bytes, [slide1, slideRels, types, oldPart, result.after.image!.part]);
    });

    it('replaces only the selected equal picture among same-slide and other-slide controls', async () => {
        const original = unzipSync(fixture('b.pptx'));
        const sharedId = [...descendants(pictureXml(original), 'blip')][0]?.attributes['r:embed'];
        expect([...descendants(pictureXml(original, slide1, 1), 'blip')][0]?.attributes['r:embed']).toBe(sharedId);
        const { bytes, notices, after } = await edit('b');
        const parts = unzipSync(bytes);
        expect(notices).toEqual(['previousPictureMayRemain']);
        expect(parts[oldPart]).toEqual(oldImage);
        expect(parts[after.image!.part]).toEqual(replacement);
        expect(pictureXml(parts, slide1, 1)).toEqual(pictureXml(original, slide1, 1));
        expect(parts[slide2]).toEqual(original[slide2]);
        const control = await inspectPptxPicture({ bytes, place: { ...target, shapeId: 'slide:0:256:shape:2' } });
        expect(control.image?.bytes).toEqual(oldImage);
    });

    it('replaces crop and preserves the rotated frame, link and animation', async () => {
        const before = unzipSync(fixture('crop-rotated-original.pptx'));
        const { bytes } = await edit('crop-rotated-original');
        const after = unzipSync(bytes);
        const picture = pictureXml(after);
        const crop = element(element(picture, 'blipFill')!, 'srcRect')!;
        expect(crop.attributes).toMatchObject({ l: '0', r: '0', t: '29575', b: '29575' });
        expect(element(picture, 'spPr')).toEqual(element(pictureXml(before), 'spPr'));
        expect(element(picture, 'nvPicPr')).toEqual(element(pictureXml(before), 'nvPicPr'));
        expect(element(parseXml(strFromU8(after[slide1]!)), 'timing'))
            .toEqual(element(parseXml(strFromU8(before[slide1]!)), 'timing'));
    });

    it('crops both horizontal edges for an image wider than a tall frame', async () => {
        const { bytes } = await edit('crop-wide-original');
        const crop = [...descendants(pictureXml(unzipSync(bytes)), 'srcRect')][0];
        expect(crop?.attributes).toMatchObject({ l: '11273', r: '11273', t: '0', b: '0' });
    });

    it('uses a centered fill when the selected picture was tiled', async () => {
        const original = repackage('a', parts => {
            parts[slide1] = strToU8(strFromU8(parts[slide1]!).replace(
                '<a:stretch><a:fillRect/></a:stretch>', '<a:tile sx="50000" sy="50000"/>',
            ));
        });
        expect([...descendants(pictureXml(unzipSync(original)), 'tile')]).toHaveLength(1);
        const { bytes } = await replacePptxPicture({ bytes: original, place: target, image: { bytes: replacement } });
        const picture = pictureXml(unzipSync(bytes));
        expect([...descendants(picture, 'tile')]).toHaveLength(0);
        expect([...descendants(picture, 'fillRect')][0]?.attributes).toEqual({});
    });

    it('uses the child frame coordinates inside a non-uniformly scaled group', async () => {
        const original = repackage('d-group', parts => {
            parts[slide1] = strToU8(strFromU8(parts[slide1]!).replace(
                '<a:chExt cx="2926080" cy="2194560"/>',
                '<a:chExt cx="5852160" cy="2194560"/>',
            ));
        });
        const { bytes } = await replacePptxPicture({
            bytes: original, place: { ...target, shapeId: 'slide:0:256:shape:1.0' }, image: { bytes: replacement },
        });
        const crop = [...descendants(pictureXml(unzipSync(bytes)), 'srcRect')][0];
        expect(strFromU8(unzipSync(bytes)[slide1]!)).toContain('a:chExt cx="5852160"');
        expect(crop?.attributes).toMatchObject({ l: '0', t: '29575' });
    });

    it.each([
        ['svg', 'svgBlip', 'ppt/media/trial-alt.svg', []],
        ['effects', 'imgProps', 'ppt/media/trial-alt-layer.png', ['pictureEffectsRemoved']],
    ])('detaches selected %s while preserving other extensions and shared media', async (name, tag, alternate, extraNotices) => {
        const before = unzipSync(fixture(name + '-original.pptx'));
        const result = await edit(name + '-original');
        const after = unzipSync(result.bytes);
        expect([...descendants(pictureXml(before), tag)]).toHaveLength(1);
        expect([...descendants(pictureXml(after), tag)]).toHaveLength(0);
        expect([...descendants(pictureXml(after), 'useLocalDpi')]).toHaveLength(1);
        expect(pictureXml(after, slide1, 1)).toEqual(pictureXml(before, slide1, 1));
        expect(after[slide2]).toEqual(before[slide2]);
        expect(after[alternate]).toEqual(before[alternate]);
        expect(result.notices).toEqual(expect.arrayContaining(['previousPictureMayRemain', ...extraNotices]));
    });

    it('drops an unused slide relationship and retains media referenced by a different owner', async () => {
        const original = repackage('svg-original', parts => {
            const xml = strFromU8(parts[slide1]!);
            const first = xml.indexOf('</p:pic>') + '</p:pic>'.length;
            parts[slide1] = strToU8(xml.slice(0, first) + xml.slice(first).replace(
                /<a:ext uri="\{96DAC541-7B7A-43D3-8B79-37D633B846F1\}">.*?<\/a:ext>/u, '',
            ));
        });
        const { bytes, notices } = await replacePptxPicture({ bytes: original, place: target, image: { bytes: replacement } });
        const after = unzipSync(bytes);
        expect(strFromU8(after[slideRels]!)).not.toContain('rIdTrialAlternate');
        expect(after['ppt/media/trial-alt.svg']).toBeDefined();
        expect(notices).toContain('previousPictureMayRemain');

        const last = await replacePptxPicture({
            bytes, place: { ...target, slide: 1, shapeId: 'slide:1:257:shape:1' }, image: { bytes: replacement },
        });
        expect(unzipSync(last.bytes)['ppt/media/trial-alt.svg']).toBeUndefined();
    });

    it('retains the detached image when a different relationship part is unreadable', async () => {
        const original = repackage('a', parts => { parts['_rels/.rels'] = strToU8('<'); });
        const { bytes, notices } = await replacePptxPicture({ bytes: original, place: target, image: { bytes: replacement } });
        expect(unzipSync(bytes)[oldPart]).toEqual(oldImage);
        expect(notices).toContain('previousPictureMayRemain');
    });

    it('reports uncertainty when a detached alternate has an unresolvable internal target', async () => {
        const original = repackage('a', parts => {
            const svg = unzipSync(fixture('svg-original.pptx'));
            const alternate = /<a:extLst>.*?<\/a:extLst>/u.exec(strFromU8(svg[slide1]!))![0];
            parts[slide1] = strToU8(strFromU8(parts[slide1]!).replace(/(<a:blip [^>]+)\/>/u, `$1>${alternate}</a:blip>`));
            parts[slideRels] = strToU8(strFromU8(parts[slideRels]!).replace('</Relationships>',
                '<Relationship Id="rIdTrialAlternate" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="https://invalid.example/alternate.svg"/></Relationships>'));
        });
        expect([...descendants(pictureXml(unzipSync(original)), 'svgBlip')]).toHaveLength(1);
        const { bytes, notices } = await replacePptxPicture({ bytes: original, place: target, image: { bytes: replacement } });
        expect(strFromU8(unzipSync(bytes)[slideRels]!)).not.toContain('rIdTrialAlternate');
        expect(notices).toEqual(['previousPictureMayRemain']);
    });

    it('inspects an inherited layout picture and refuses to edit it', async () => {
        const bytes = fixture('d-layout.pptx');
        const place = { ...target, shapeId: 'layout:ppt/slideLayouts/slideLayout7.xml:0' };
        expect(await inspectPptxPicture({ bytes, place })).toMatchObject({
            replaceable: false, reason: 'layoutOrMasterPicture', image: { part: oldPart, bytes: oldImage },
        });
        await expect(replacePptxPicture({ bytes, place, image: { bytes: replacement } }))
            .rejects.toMatchObject({ code: 'layoutOrMasterPicture' });
    });

    it('preserves a layout image referenced with mixed-case part names', async () => {
        const layout = 'ppt/slideLayouts/slideLayout7.xml';
        const inherited = unzipSync(fixture('d-layout.pptx'));
        const bytes = repackage('a', parts => {
            const layoutRels = 'ppt/slideLayouts/_rels/slideLayout7.xml.rels';
            parts[layout] = inherited[layout]!;
            parts[layoutRels] = strToU8(strFromU8(inherited[layoutRels]!).replace('../media/image1.jpg', '../Media/IMAGE1.JPG'));
            parts['PPT/MEDIA/PICTURE-EDIT-1.PNG'] = replacement;
        });
        const edited = await replacePptxPicture({ bytes, place: target, image: { bytes: replacement } });
        expect(edited.notices).toEqual(['previousPictureMayRemain']);
        expect(unzipSync(edited.bytes)[oldPart]).toEqual(oldImage);
        expect(edited.after.image?.part).toBe('ppt/media/picture-edit-2.png');
        expect(await inspectPptxPicture({ bytes: edited.bytes, place: { ...target, shapeId: `layout:${layout}:0` } }))
            .toMatchObject({ image: { bytes: oldImage } });
    });

    it('agrees on compound-file protection when only one encryption stream is present', async () => {
        const incomplete = fixture('password.pptx').slice();
        const stream = Buffer.from('EncryptionInfo\0', 'utf16le');
        const offset = Buffer.from(incomplete).indexOf(stream);
        expect(offset).toBeGreaterThan(0);
        incomplete.fill(0, offset, offset + stream.length);
        await expect(inspectPptx(incomplete, target)).rejects.toMatchObject({ code: 'unreadableFile' });
        await expect(inspectPptxPicture({ bytes: incomplete, place: target })).resolves.toMatchObject({ reason: 'unreadableFile' });
        const encrypted = fixture('password.pptx');
        await expect(inspectPptx(encrypted, target)).rejects.toMatchObject({ code: 'office_password' });
        await expect(inspectPptxPicture({ bytes: encrypted, place: target })).resolves.toMatchObject({ reason: 'encryptedFile' });
    });

    it('inspects an inherited master picture and refuses description edits', async () => {
        const layout = 'ppt/slideLayouts/slideLayout7.xml';
        const master = 'ppt/slideMasters/slideMaster1.xml';
        const masterRels = 'ppt/slideMasters/_rels/slideMaster1.xml.rels';
        const bytes = repackage('d-layout', parts => {
            const layoutXml = strFromU8(parts[layout]!);
            const picture = /<p:pic>.*?<\/p:pic>/u.exec(layoutXml)![0];
            parts[layout] = strToU8(layoutXml.replace(picture, ''));
            parts[master] = strToU8(strFromU8(parts[master]!).replace('</p:spTree>', picture + '</p:spTree>'));
            parts[masterRels] = strToU8(strFromU8(parts[masterRels]!).replace('</Relationships>',
                '<Relationship Id="rIdTrialImage" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/image1.jpg"/></Relationships>'));
        });
        const place = { ...target, shapeId: 'master:ppt/slideMasters/slideMaster1.xml:5' };
        expect(await inspectPptxPicture({ bytes, place })).toMatchObject({
            replaceable: false, reason: 'layoutOrMasterPicture', image: { part: oldPart, bytes: oldImage },
        });
        await expect(replacePptxPicture({ bytes, place, description: '' }))
            .rejects.toMatchObject({ code: 'layoutOrMasterPicture' });
    });

    it('changes only the description, with XML attribute characters and whitespace intact', async () => {
        const original = fixture('effects-original.pptx');
        const description = 'A "new" <caption> & detail\n\t';
        const { bytes, before, after, notices } = await replacePptxPicture({ bytes: original, place: target, description });
        expect(after.description).toBe(description);
        expect(after.image).toEqual(before.image);
        expect(notices).toEqual([]);
        expect(await inspectPptxPicture({ bytes, place: target })).toMatchObject({ description, image: before.image });
        expectUnchangedMembers(original, bytes, [slide1]);
    });

    it('uses JPEG EXIF orientation and accepts GIF', async () => {
        const exif = Uint8Array.of(
            0xff, 0xe1, 0, 34, 69, 120, 105, 102, 0, 0, 73, 73, 42, 0, 8, 0, 0, 0,
            1, 0, 0x12, 1, 3, 0, 1, 0, 0, 0, 6, 0, 0, 0, 0, 0, 0, 0,
        );
        const rotated = new Uint8Array(oldImage.length + exif.length);
        rotated.set(oldImage.subarray(0, 2));
        rotated.set(exif, 2);
        rotated.set(oldImage.subarray(2), exif.length + 2);
        const jpeg = await edit('a', target, rotated);
        const jpegCrop = [...descendants(pictureXml(unzipSync(jpeg.bytes)), 'srcRect')][0];
        expect(jpeg.after.image?.contentType).toBe('image/jpeg');
        expect(jpegCrop?.attributes).toMatchObject({ l: '0', r: '0', t: '34180', b: '34180' });
        const gif = new Uint8Array(Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64'));
        const gifResult = await edit('a', target, gif);
        expect(gifResult.after.image).toMatchObject({ bytes: gif, contentType: 'image/gif' });
    });

    it('returns typed place, picture, image and file refusals', async () => {
        const bytes = fixture('a.pptx');
        for (const [shapeId, code] of [
            ['slide:0:256:shape:9', 'placeNotFound'], ['slide:0:256:shape:0', 'notAPicture'],
            ['slide:0:257:shape:1', 'placeNotFound'],
        ]) {
            const place = { ...target, shapeId };
            expect(await inspectPptxPicture({ bytes, place })).toMatchObject({ replaceable: false, reason: code });
            await expect(replacePptxPicture({ bytes, place, description: '' })).rejects.toMatchObject({ code });
        }
        await expect(replacePptxPicture({ bytes, place: target, image: { bytes: Uint8Array.of(1) } }))
            .rejects.toMatchObject({ code: 'unsupportedImage' });
        const macro = repackage('a', parts => {
            parts[types] = strToU8(strFromU8(parts[types]!).replace(
                'application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml',
                'application/vnd.ms-powerpoint.presentation.macroEnabled.main+xml',
            ));
        });
        const encrypted = bytes.slice();
        const view = new DataView(encrypted.buffer);
        const directory = view.getUint32(encrypted.length - 6, true);
        view.setUint16(directory + 8, view.getUint16(directory + 8, true) | 1, true);
        for (const [input, code] of [
            [macro, 'macroFile'], [encrypted, 'encryptedFile'], [Uint8Array.of(1), 'unreadableFile'],
        ] as const) {
            expect(await inspectPptxPicture({ bytes: input, place: target })).toMatchObject({ replaceable: false, reason: code });
            await expect(replacePptxPicture({ bytes: input, place: target, description: '' })).rejects.toMatchObject({ code });
        }
    });
});

it('tells the pictures of a slide apart, by their number and their description', async () => {
    const files = unzipSync(readFileSync(new URL('./fixtures/b.pptx', import.meta.url)));
    const slide = strFromU8(files['ppt/slides/slide1.xml']!);
    const source = /<p:pic>.*?<\/p:pic>/su.exec(slide)![0];
    const described = (text: string) => source.replace(/ descr="[^"]*"/u, '').replace('<p:cNvPr ', `<p:cNvPr ${text ? `descr="${text}" ` : ''}`);
    const names = async (...pictures: string[]) => {
        const bytes = zipSync({ ...files, 'ppt/slides/slide1.xml': strToU8(slide.replace(source, () => pictures.join(''))) });
        return Promise.all(pictures.map(async (_, index) => {
            const read = await inspectPptxPicture({ bytes, place: { format: 'pptx', slide: 0, shapeId: `slide:0:256:shape:${index + 1}` } });
            return read.replaceable ? read.name : read.reason;
        }));
    };
    expect(await names(described('Two pots'), described('Two pots'), described(''))).toEqual(['1 · Two pots', '2 · Two pots', '3']);
});
