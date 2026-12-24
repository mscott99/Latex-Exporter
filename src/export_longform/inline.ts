import { node, metadata_for_unroll, ExportPluginSettings } from "./interfaces";
import { explicit_label } from "./labels";
import { format_label } from "./labels";
import { escape_latex } from "./utils";
import { parse_inline } from "./parseMarkdown";	

export function split_inline<ClassObj extends node>(
	inline_arr: node[],
	class_regexp: RegExp,
	make_obj: (
		args: RegExpMatchArray,
		settings: ExportPluginSettings,
	) => ClassObj,
	settings: ExportPluginSettings,
): node[] {
	const new_inline: node[] = [];
	for (const text of inline_arr) {
		if (text instanceof Text) {
			let current_match: RegExpMatchArray | null = null;
			let start_index = 0;
			while ((current_match = class_regexp.exec(text.content)) !== null) {
				if (current_match.index == null) {
					throw new Error("current_match.index is undefined");
				}
				const prev_chunk = text.content.slice(
					start_index,
					current_match.index,
				);
				if (prev_chunk !== "") {
					new_inline.push(new Text(prev_chunk));
				}
				new_inline.push(make_obj(current_match, settings));
				start_index = current_match.index + current_match[0].length;
			}
			const last_string = text.content.slice(start_index);
			if (last_string !== "") {
				new_inline.push(new Text(last_string));
			}
		} else {
			new_inline.push(text);
		}
	}
	return new_inline;
}

/**
 * Bold and italics. They may enclose inline math, which is already split off:
 * stand each formula in for one private-use character while matching.
 */
export function split_styles(
	inline_arr: node[],
	settings: ExportPluginSettings,
): node[] {
	const formulas: InlineMath[] = [];
	const masked: node[] = [];
	for (const elt of inline_arr) {
		let piece: string;
		if (elt instanceof InlineMath) {
			piece = String.fromCharCode(0xf000 + formulas.length);
			formulas.push(elt);
		} else if (elt instanceof Text) {
			piece = elt.content;
		} else {
			masked.push(elt);
			continue;
		}
		const last = masked[masked.length - 1];
		if (last instanceof Text) {
			last.content += piece;
		} else {
			masked.push(new Text(piece));
		}
	}
	let styled = split_inline<Strong>(
		masked,
		Strong.get_regexp(),
		Strong.build_from_match,
		settings,
	);
	styled = split_inline<Emphasis>(
		styled,
		Emphasis.get_regexp(),
		Emphasis.build_from_match,
		settings,
	);

	const formula_at = (char: string) =>
		formulas[char.charCodeAt(0) - 0xf000];
	const placeholder = /([\uF000-\uF8FF])/;
	const result: node[] = [];
	for (const elt of styled) {
		if (elt instanceof Strong || elt instanceof Emphasis) {
			elt.content = elt.content.replace(
				new RegExp(placeholder, "g"),
				(char) => "$" + formula_at(char).content + "$",
			);
			result.push(elt);
		} else if (elt instanceof Text) {
			for (const part of elt.content.split(placeholder)) {
				if (placeholder.test(part)) {
					result.push(formula_at(part));
				} else if (part !== "") {
					result.push(new Text(part));
				}
			}
		} else {
			result.push(elt);
		}
	}
	return result;
}

export class ExplicitRef implements node {
	label: string;
	constructor(identifier: string, name: string) {
		this.label = identifier + "-" + name;
	}
	static get_regexp(): RegExp {
		return /@(ref|loc|tbl|eq|lem|sec|lst|thm|def|ex|exr|prf|alg)\-([\w_:\-]+)/g; // parse only after parsing for citations.
	}
	static build_from_match(
		regexmatch: RegExpMatchArray,
		settings: ExportPluginSettings,
	): ExplicitRef {
		return new ExplicitRef(regexmatch[1], regexmatch[2]);
	}
	async unroll(
		data: metadata_for_unroll,
		settings: ExportPluginSettings,
	): Promise<node[]> {
		return [this];
	}
	async latex(
		buffer: Buffer,
		buffer_offset: number,
		settings: ExportPluginSettings,
	) {
		return (
			buffer_offset +
			buffer.write(
				"\\Cref{" + format_label(this.label) + "}",
				buffer_offset,
			)
		);
	}
}

export class Text implements node {
	content: string;
	constructor(content: string) {
		this.content = content;
	}
	async unroll(): Promise<node[]> {
		return [this];
	}
	async latex(
		buffer: Buffer,
		buffer_offset: number,
		settings: ExportPluginSettings,
	) {
		return (
			buffer_offset +
			buffer.write(escape_latex(this.content), buffer_offset)
		);
	}
}

export class Emphasis implements node {
	static get_regexp(): RegExp {
		return /(?:\*(\S.*?)\*)|(?:_(\S.*?)_)/gs;
	}
	content: string;
	label: string | undefined;
	static build_from_match(
		regexmatch: RegExpMatchArray,
		settings: ExportPluginSettings,
	): Emphasis {
		if (regexmatch[1] !== undefined) {
			return new Emphasis(regexmatch[1]);
		} else if (regexmatch[2] !== undefined) {
			return new Emphasis(regexmatch[2]);
		} else {
			throw new Error("Unexpected regex match");
		}
	}
	constructor(content: string) {
		this.content = content;
	}
	async unroll(): Promise<node[]> {
		return [this];
	}
	async latex(
		buffer: Buffer,
		buffer_offset: number,
		settings: ExportPluginSettings,
	) {
		return (
			buffer_offset +
			buffer.write("\\emph{" + this.content + "}", buffer_offset)
		);
	}
}

export class DoubleQuotes implements node {
	static get_regexp(): RegExp {
		return /(?:"(\S.*?)")/gs;
	}
	content: node[]; // parsed, so that math and links survive inside quotes.
	label: string | undefined;
	static build_from_match(
		regexmatch: RegExpMatchArray,
		settings: ExportPluginSettings,
	): DoubleQuotes {
		return new DoubleQuotes(
			parse_inline([new Text(regexmatch[1])], settings),
		);
	}
	constructor(content: node[]) {
		this.content = content;
	}
	async unroll(
		data: metadata_for_unroll,
		settings: ExportPluginSettings,
	): Promise<node[]> {
		const new_content: node[] = [];
		for (const elt of this.content) {
			new_content.push(...(await elt.unroll(data, settings)));
		}
		this.content = new_content;
		return [this];
	}
	async latex(
		buffer: Buffer,
		buffer_offset: number,
		settings: ExportPluginSettings,
	) {
		let offset = buffer_offset + buffer.write("``", buffer_offset);
		for (const elt of this.content) {
			offset = await elt.latex(buffer, offset, settings);
		}
		return offset + buffer.write('"', offset);
	}
}

export class SingleQuotes implements node {
	static get_regexp(): RegExp {
		return /(?:'(\S.*?)')/gs;
	}
	content: node[]; // parsed, so that math and links survive inside quotes.
	label: string | undefined;
	static build_from_match(
		regexmatch: RegExpMatchArray,
		settings: ExportPluginSettings,
	): SingleQuotes {
		return new SingleQuotes(
			parse_inline([new Text(regexmatch[1])], settings),
		);
	}
	constructor(content: node[]) {
		this.content = content;
	}
	async unroll(
		data: metadata_for_unroll,
		settings: ExportPluginSettings,
	): Promise<node[]> {
		const new_content: node[] = [];
		for (const elt of this.content) {
			new_content.push(...(await elt.unroll(data, settings)));
		}
		this.content = new_content;
		return [this];
	}
	async latex(
		buffer: Buffer,
		buffer_offset: number,
		settings: ExportPluginSettings,
	) {
		let offset = buffer_offset + buffer.write("`", buffer_offset);
		for (const elt of this.content) {
			offset = await elt.latex(buffer, offset, settings);
		}
		return offset + buffer.write("'", offset);
	}
}

export class Strong implements node {
	// similar to emphasis but with double asterisks
	static get_regexp(): RegExp {
		return /(?:\*\*(\S.*?)\*\*)|(?:__(\S.*?)__)/gs;
	}
	content: string;
	label: string | undefined;
	static build_from_match(
		regexmatch: RegExpMatchArray,
		settings: ExportPluginSettings,
	): Strong {
		if (regexmatch[1] !== undefined) {
			return new Strong(regexmatch[1]);
		} else if (regexmatch[2] !== undefined) {
			return new Strong(regexmatch[2]);
		} else {
			throw new Error("Unexpected regex match");
		}
	}
	constructor(content: string) {
		this.content = content;
	}
	async unroll(): Promise<node[]> {
		return [this];
	}
	async latex(
		buffer: Buffer,
		buffer_offset: number,
		settings: ExportPluginSettings,
	) {
		return (
			buffer_offset +
			buffer.write("\\textbf{" + this.content + "}", buffer_offset)
		);
	}
}

export class InlineMath implements node {
	static get_regexp(): RegExp {
		return /\$([^\$]+)\$(?:{(.*?)})?/g;
	}
	content: string;
	label: string | undefined;
	static build_from_match(
		regexmatch: RegExpMatchArray,
		settings: ExportPluginSettings,
	): InlineMath {
		return new InlineMath(regexmatch[1], regexmatch[2]);
	}
	constructor(content: string, label?: string) {
		this.content = content;
		this.label = label;
	}
	async unroll(): Promise<node[]> {
		return [this];
	}
	async latex(
		buffer: Buffer,
		buffer_offset: number,
		settings: ExportPluginSettings,
	) {
		return (
			buffer_offset +
			buffer.write("$" + this.content + "$", buffer_offset)
		);
	}
}

export class InlineCode implements node {
	code: string;
	static get_regexp(): RegExp {
		return /`(.*?)`/gs;
	}
	static build_from_match(
		match: RegExpMatchArray,
		settings: ExportPluginSettings,
	): InlineCode {
		return new InlineCode(match[1]);
	}
	constructor(content: string) {
		this.code = content;
	}
	async unroll(): Promise<node[]> {
		return [this];
	}
	async latex(
		buffer: Buffer,
		buffer_offset: number,
		settings: ExportPluginSettings,
	) {
		return (
			buffer_offset +
			buffer.write(
				"\\texttt{" + this.code.replace("_", "_") + "}",
				buffer_offset,
			)
		);
	}
}
