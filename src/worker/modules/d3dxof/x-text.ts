import { XBinaryFormatError } from './x-binary';
import type { XTemplate } from './x-templates';
import { packXMembers, type XDataObject } from './x-data';

export type { XDataObject } from './x-data';

type Token = { kind: 'word' | 'number' | 'string' | 'punct'; value: string };

/** Text lexer and template-directed value parser for uncompressed .x data objects. */
export function readXText(bytes: Uint8Array, templates: Map<string, XTemplate>): XDataObject[] {
    const source = new TextDecoder('windows-1252').decode(Uint8Array.from(bytes));
    if (!/^xof \d{4}txt (0032|0064)/.test(source.slice(0,16)))
        throw new XBinaryFormatError('not an uncompressed text x file');
    const tokens: Token[] = [];
    let at = 16;
    while (at < source.length) {
        const tail = source.slice(at);
        const skip = /^(?:\s+|\/\/[^\r\n]*|#[^\r\n]*)/.exec(tail);
        if (skip) { at += skip[0].length; continue; }
        const c = source[at];
        if ('{}[],;'.includes(c)) { tokens.push({kind:'punct',value:c}); at++; continue; }
        if (c === '"') {
            let end = at + 1;
            while (end < source.length && source[end] !== '"') end++;
            if (end === source.length) throw new XBinaryFormatError('unterminated string');
            tokens.push({kind:'string',value:source.slice(at+1,end)}); at = end+1; continue;
        }
        const number = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?/.exec(tail);
        if (number) { tokens.push({kind:'number',value:number[0]}); at += number[0].length; continue; }
        const word = /^[A-Za-z_][A-Za-z_0-9.\-]*/.exec(tail);
        if (word) { tokens.push({kind:'word',value:word[0]}); at += word[0].length; continue; }
        throw new XBinaryFormatError(`invalid text character at ${at}`);
    }
    let pos = 0;
    const fail = (): never => { throw new XBinaryFormatError(`invalid text data near token ${pos}`); };
    const take = (value: string) => { if (tokens[pos++]?.value !== value) fail(); };
    const separators = () => { while (tokens[pos]?.value === ',' || tokens[pos]?.value === ';') pos++; };
    const word = () => { const t=tokens[pos++]; return t?.kind === 'word' ? t.value : fail(); };
    const objects: XDataObject[] = [];
    const reader = {
        number: (type: string) => {
            separators();
            const t=tokens[pos++]; if (!t || t.kind !== 'number') fail();
            const value=Number(t.value); if (!Number.isFinite(value)) fail();
            if (type !== 'FLOAT' && type !== 'DOUBLE' && !Number.isInteger(value)) fail();
            return value;
        },
        string: () => {
            separators();
            const t=tokens[pos++]; return t?.kind === 'string' ? t.value : fail();
        },
    };
    const object = (depth: number): XDataObject => {
        if (depth > 256) fail();
        const type = word();
        const schema = templates.get(type.toLowerCase());
        if (!schema) return fail();
        const name = tokens[pos]?.kind === 'word' ? word() : null;
        take('{');
        const packed = packXMembers(schema, templates, reader);
        separators();
        const children: XDataObject['children'] = [];
        while (tokens[pos]?.value !== '}') {
            if (pos >= tokens.length) fail();
            if (tokens[pos].value === '{') {
                pos++; const reference=word(); take('}'); children.push({reference});
            } else children.push(object(depth+1));
            separators();
        }
        take('}');
        return {type,name,...packed,children};
    };
    while (pos < tokens.length) { separators(); if (pos < tokens.length) objects.push(object(0)); }
    return objects;
}
