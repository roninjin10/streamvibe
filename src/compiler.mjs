import ts from "typescript";

// A slash can begin an expression here, even when the scanner initially
// reads it as /=. Keep division after values and postfix operators intact.
const regexAfter = new Set([
  "(", "[", "{", ",", ":", "?", ";", "=>", "...",
  "return", "throw", "yield", "case", "await", "typeof", "void", "delete",
  "else", "do", "default", "~", "&&", "||", "??", "&", "|", "^",
  "==", "!=", "===", "!==", "<", "<=", ">", ">=", "in", "instanceof",
  "+", "-", "*", "**", "/", "%", "<<", ">>", ">>>",
]);

const controlHeaders = new Set(["if", "while", "for", "with"]);

// A slash after } can start a statement or divide an object. After >
// it can follow a comparison or a type assertion. Ask the TypeScript
// parser once per source, and only if we encounter an ambiguous slash.
function regexOffsets(source) {
  const file = ts.createSourceFile("input.ts", source, ts.ScriptTarget.Latest);
  const offsets = new Set();
  const pending = [file];
  while (pending.length) {
    const node = pending.pop();
    if (ts.isRegularExpressionLiteral(node)) offsets.add(node.getStart(file));
    else ts.forEachChild(node, (child) => {
      pending.push(child);
    });
  }
  return offsets;
}

// Retain offsets into the original text. Strings, comments and template chunks
// never participate in brace matching or declaration recognition.
function scan(source) {
  let regexes;
  const K = ts.SyntaxKind,
    scanner = ts.createScanner(
      ts.ScriptTarget.Latest,
      true,
      ts.LanguageVariant.Standard,
      source,
    );
  const tokens = [],
    stack = [],
    templates = [],
    headers = [];
  let expressionStart = true;
  for (let k = scanner.scan(); k !== K.EndOfFileToken; k = scanner.scan()) {
    const prev = tokens.at(-1);
    if (k === K.SlashToken || k === K.SlashEqualsToken) {
      const ambiguous = prev?.kind === K.CloseBraceToken || prev?.kind === K.GreaterThanToken;
      const startsRegex = ambiguous
        ? (regexes ??= regexOffsets(source)).has(scanner.getTokenPos())
        : expressionStart;
      if (startsRegex) k = scanner.reScanSlashToken();
    }
    if (k === K.CloseBraceToken && templates.at(-1) === stack.length) {
      k = scanner.reScanTemplateToken(false);
      if (k === K.TemplateTail) templates.pop();
    }
    if (k === K.TemplateHead) templates.push(stack.length);
    const t = {
      kind: k,
      text: scanner.getTokenText(),
      a: scanner.getTokenPos(),
      b: scanner.getTextPos(),
      depth: stack.length,
    };
    // A keyword after a property access is a name, even in obj.if(...).
    // The ')' in if (f()) begins a statement. The inner ')' ends a call.
    if (k === K.OpenParenToken) {
      // Only consult the older token when opening a parenthesized group.
      const forAwait = prev?.text === "await" && tokens.at(-2)?.text === "for";
      const header = tokens.length - (forAwait ? 2 : 1);
      const before = tokens[header - 1]?.kind;
      headers.push(
        before !== K.DotToken &&
        before !== K.QuestionDotToken &&
        controlHeaders.has(tokens[header]?.text)
          ? tokens[header].kind
          : K.Unknown,
      );
    }
    if (k === K.CloseParenToken) {
      expressionStart = !!headers.pop();
    } else if (k === K.ExclamationToken) {
      // ! can be prefix negation or a postfix non-null assertion. Only
      // the prefix position permits a regex immediately after it.
      expressionStart = expressionStart || scanner.hasPrecedingLineBreak();
    } else {
      const property =
        prev?.kind === K.DotToken || prev?.kind === K.QuestionDotToken;
      // Only the separator of a for-of loop starts its iterable expression.
      expressionStart =
        (k === K.OfKeyword &&
          headers.at(-1) === K.ForKeyword &&
          !expressionStart &&
          !property &&
          ![K.ConstKeyword, K.LetKeyword, K.VarKeyword].includes(prev.kind)) ||
        (regexAfter.has(t.text) && (!property || !id.test(t.text))) ||
        (k >= K.FirstAssignment && k <= K.LastAssignment) ||
        k === K.TemplateHead ||
        k === K.TemplateMiddle;
    }
    if (k === K.OpenBraceToken) stack.push(tokens.length);
    if (k === K.CloseBraceToken && stack.length)
      tokens[stack.pop()].end = tokens.length;
    tokens.push(t);
  }
  return tokens;
}
const id = /^[A-Za-z_$][\w$]*$/;
export function lower(input) {
  const { code, segments, diagnostics } = analyze(input);
  return { code, segments, diagnostics };
}
export function analyze({ source, fileName }) {
  const tokens = scan(source),
    defs = new Map(),
    diagnostics = [],
    edits = [],
    graphs = [];
  const lineStarts = [0];
  for (const m of source.matchAll(/\n/g)) lineStarts.push(m.index + 1);
  function point(offset, length) {
    let lo = 0,
      hi = lineStarts.length;
    while (lo + 1 < hi) {
      const mid = (lo + hi) >> 1;
      if (lineStarts[mid] <= offset) lo = mid;
      else hi = mid;
    }
    return { line: lo + 1, column: offset - lineStarts[lo] + 1, length };
  }
  function error(t, n, message) {
    const { line, column } = point(t.a, 0);
    diagnostics.push({ line, column, code: "SV" + n, message });
  }
  function edit(a, b, text) {
    edits.push({
      a,
      b,
      text: text + (source.slice(a, b).match(/\r?\n/g) ?? []).join(""),
    });
  }
  const word = (i) => tokens[i]?.text;
  // In "=> x is { ... }" the record belongs to a type predicate.
  // A return type named "is" can also immediately precede a real body.
  function opensPredicateType(j) {
    if (word(j - 1) !== "is") return false;
    const subject = word(j - 2);
    if (!id.test(subject) || subject === "typeof") return false;
    return (
      word(j - 3) === "=>" ||
      (subject !== "is" && word(j - 3) === "asserts" && word(j - 4) === "=>")
    );
  }
  let typeIds;
  function typeSpan(a, b) {
    // Keep interior trivia for the source map, excluding trailing comments
    // that could swallow generated punctuation.
    const end = tokens[b - 1].b;
    // A short, single token is its own string key. Intern long or compound
    // types as numbers so they cannot collide with a token such as "0".
    if (b === a + 1 && tokens[a].text.length <= 64) {
      const text = tokens[a].text;
      return { text, id: text, end };
    }
    // Cap the work per link when a stage is reused. JSON preserves token
    // boundaries and quoted whitespace in the key.
    typeIds ??= new Map();
    const key = JSON.stringify(tokens.slice(a, b).map((t) => t.text));
    if (!typeIds.has(key)) typeIds.set(key, typeIds.size);
    return { text: source.slice(tokens[a].a, end), id: typeIds.get(key), end };
  }
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i],
      kind = t.text,
      name = word(i + 1);
    if (
      t.depth ||
      !["source", "stage", "sink", "dlq", "pipeline"].includes(kind) ||
      !name ||
      !id.test(name)
    )
      continue;
    if (
      i &&
      ![";", "}"].includes(word(i - 1)) &&
      !source.slice(tokens[i - 1].b, t.a).includes("\n")
    )
      continue;
    // A contextual word followed by an operator (e.g. "source instanceof")
    // remains ordinary Vibe code. Skip object literals in structural types.
    if (["instanceof", "in", "as", "satisfies"].includes(name)) continue;
    // A statement ending in a contextual word can be followed by a
    // declaration on the next line, without an intervening semicolon.
    if (
      ["function", "class", "const", "let", "var", "export", "import"].includes(
        name,
      ) &&
      source.slice(t.b, tokens[i + 1].a).includes("\n")
    )
      continue;
    let j = i + 2;
    while (j < tokens.length && word(j) !== ";") {
      if (word(j) === "{") {
        if (
          tokens[j].end != null &&
          (["&", "|", ":", "(", "[", ",", "!", "<", "=>", "?"].includes(
            word(j - 1),
          ) ||
            (["extends", "keyof", "readonly"].includes(word(j - 1)) &&
              word(j - 2) !== ".") ||
            (word(j - 1) === ">" && word(j - 2) === "-") ||
            opensPredicateType(j))
        ) {
          j = tokens[j].end + 1;
          continue;
        }
        break;
      }
      j++;
    }
    const open = tokens[j],
      end = open?.end;
    if (end == null) {
      error(t, 1000, "Expected a braced " + kind + " declaration");
      continue;
    }
    const d = {
      kind,
      name,
      t,
      open,
      close: tokens[end],
      concurrency: 1,
      retries: 0,
      onError: "fail",
      atomic: false,
    };
    if (defs.has(name)) error(t, 1005, "Duplicate declaration " + name);
    defs.set(name, d);
    const iHead = i + 2;
    i = end;
    if (kind === "pipeline") {
      const body = tokens.slice(j + 1, end);
      let p = 0;
      // Keep each occurrence so even repeated stages have their own location.
      const next = () => body[p++];
      const take = (x) => body[p]?.text === x && !!next();
      const stages = [];
      const ok = iHead === j && take("from");
      const from = next();
      let to, dlq;
      while (take("|") && take(">")) {
        if (take("to")) {
          to = next();
          break;
        }
        stages.push(next());
      }
      take(";");
      if (take("dlq")) {
        dlq = next();
        take(";");
      }
      if (!ok || !from || !to || p !== body.length)
        error(t, 1000, "Expected from Source |> Stage |> to Sink; dlq Queue");
      else d.route = { from, stages, to, dlq };
      continue;
    }
    let arrow = iHead;
    if (kind !== "source") {
      let close = iHead + 3;
      let depth = 1;
      for (; close < j; close++) {
        if (word(close) === "(") depth++;
        if (word(close) === ")" && --depth === 0) break;
      }
      if (
        word(iHead) !== "(" ||
        word(iHead + 1) !== "in" ||
        word(iHead + 2) !== ":" ||
        close <= iHead + 3 ||
        close >= j ||
        (kind !== "stage" && close + 1 !== j)
      ) {
        error(t, 1000, "Invalid " + kind + " signature");
        continue;
      }
      d.input = typeSpan(iHead + 3, close);
      arrow = close + 1;
    }
    if (kind === "source" || kind === "stage") {
      const first = arrow + 2;
      let bang = first;
      let depth = 0;
      for (; bang < j; bang++) {
        const token = word(bang);
        if (token === "!" && !depth && !tokens[bang].depth) break;
        if (["(", "[", "<"].includes(token)) depth++;
        if ([")", "]", ">"].includes(token)) depth--;
      }
      if (
        word(arrow) !== "-" ||
        word(arrow + 1) !== ">" ||
        first >= bang ||
        bang + 1 === j
      ) {
        error(
          t,
          1000,
          kind === "source"
            ? "Expected -> ItemType"
            : "Invalid stage signature",
        );
        continue;
      }
      d.output = typeSpan(first, bang);
      if (kind === "source") {
        edit(
          t.a,
          tokens[first].a,
          "export effect function* " + name + "(): __svStream.Stream<",
        );
        if (bang < j) edit(tokens[bang].a, tokens[bang].b, ",");
        edit(open.a, open.b, "> {");
        continue;
      }
    }
    const seen = new Set();
    let k = j + 1;
    while (k < end && word(k) !== "run") {
      if (word(k) === ";") {
        k++;
        continue;
      }
      const key = word(k),
        at = tokens[k++];
      if (kind === "dlq") {
        k--;
        break;
      }
      const allowed =
        kind === "stage"
          ? ["concurrency", "batch", "timeout", "retries", "onError"]
          : ["atomic"];
      if (!allowed.includes(key) || seen.has(key)) {
        error(at, 1000, "Unknown or repeated policy " + key);
        break;
      }
      seen.add(key);
      let value = word(k++);
      if (value === "-") value += word(k++);
      if (key === "atomic") {
        if (!["true", "false"].includes(value))
          error(at, 1000, "Expected true or false");
        d.atomic = value === "true";
      } else if (key === "onError") {
        if (!["deadLetter", "fail", "skip"].includes(value))
          error(at, 1000, "Invalid error policy");
        else d.onError = value;
      } else if (key === "timeout") {
        const duration =
          /^["']([1-9]\d* (?:millisecond|second|minute|hour)s?)["']$/.exec(
            value,
          );
        if (!duration)
          error(at, 1000, 'Expected a positive duration such as "5 seconds"');
        else d.timeout = duration[1].replace(/milliseconds?$/, "millis");
      } else if (
        !/^\d+$/.test(value) ||
        !Number.isSafeInteger(+value) ||
        +value < (key === "retries" ? 0 : 1)
      ) {
        error(
          at,
          key === "concurrency" ? 1001 : 1006,
          "Invalid " + key + " bound " + value,
        );
      } else d[key] = +value;
    }
    let arg = "item",
      start = open.b,
      finish = d.close.a;
    if (
      word(k) === "run" &&
      word(k + 1) === "(" &&
      id.test(word(k + 2)) &&
      word(k + 3) === ")" &&
      word(k + 4) === "{" &&
      tokens[k + 4].end !== undefined
    ) {
      arg = word(k + 2);
      start = tokens[k + 4].b;
      finish = tokens[tokens[k + 4].end].a;
      if (tokens.slice(tokens[k + 4].end + 1, end).some((x) => x.text !== ";"))
        error(t, 1000, "run must be last");
    } else if (kind !== "dlq") {
      error(t, 1000, "Expected run(item) { ... }");
      continue;
    }
    const inputStart = tokens[iHead + 3].a;
    edit(
      t.a,
      inputStart,
      "export effect function " +
        name +
        "(" +
        arg +
        ": " +
        (d.batch ? "Array<" : ""),
    );
    const inputEnd = d.input.end;
    const brace = " { " + (d.atomic ? "uninterruptible { " : "");
    const paramEnd = d.batch ? ">)" : ")";
    if (d.output) {
      const outputStart = tokens[arrow + 2].a;
      edit(inputEnd, outputStart, paramEnd + ": ");
      edit(open.a, start, brace);
    } else edit(inputEnd, start, paramEnd + brace);
    edit(finish, d.close.b, d.atomic ? "} }" : "}");
  }
  for (const d of defs.values()) {
    if (!d.route) continue;
    const { from, stages: via, to, dlq } = d.route;
    const ref = (token, kind) => {
      const found = defs.get(token.text);
      if (found?.kind === kind) return found;
      error(token, 1004, "Unknown " + kind + " " + token.text);
    };
    const src = ref(from, "source"),
      sink = ref(to, "sink"),
      queue = dlq && ref(dlq, "dlq");
    let prev = src,
      expr = "__sv.start(" + from.text + "(), __stats)",
      helpers = "";
    const stages = [];
    for (const [index, token] of [...via, to].entries()) {
      const x = token === to ? sink : ref(token, "stage");
      if (prev?.output && x?.input && prev.output.id !== x.input.id)
        error(
          token,
          1002,
          prev.name +
            " emits " +
            prev.output.text +
            " but " +
            x.name +
            " expects " +
            x.input.text,
        );
      prev = x;
      if (x?.kind !== "stage") continue;
      const { name, concurrency, batch, retries, timeout, onError } = x;
      if (onError === "deadLetter" && !queue)
        error(token, 1003, name + " needs a dlq");
      const opts = { name, concurrency, retries, timeout, onError };
      stages.push({ ...opts, batch });
      const fn = "__sv_" + d.name + "_" + index;
      helpers +=
        "effect function " +
        fn +
        "<E,R>(jobs:(void!E!R)[]) { for concurrent(" +
        concurrency +
        ") (const job of jobs) { try job } } ";
      if (batch) expr = "__sv.batch(" + expr + "," + batch + ")";
      expr =
        "__sv.step(" +
        expr +
        ", " +
        name +
        ", " +
        JSON.stringify(opts) +
        ", __stats, " +
        fn +
        (queue ? ", " + queue.name : "") +
        ")";
    }
    graphs.push({
      name: d.name,
      from: from.text,
      stages,
      to: to.text,
      atomic: sink?.atomic,
      dlq: dlq?.text,
    });
    edit(
      d.t.a,
      d.close.b,
      helpers +
        "export effect function " +
        d.name +
        "() { const __stats=try __sv.begin; const __start=try __svClock.currentTimeMillis; for try (const __row of " +
        expr +
        ") { try __svEffect.scoped(" +
        to.text +
        "(__row.value)); __stats.succeeded+=__row.weight } __stats.resourcesClosed=true; __stats.durationMs=(try __svClock.currentTimeMillis)-__start; return __stats }",
    );
  }
  edits.sort((a, b) => a.a - b.a);
  if (edits.length)
    edits[0].text =
      'import * as __sv from "streamvibe"; import {Stream as __svStream, Clock as __svClock, Effect as __svEffect} from "effect"; ' +
      edits[0].text;
  let code = "",
    offset = 0,
    column = 1;
  const segments = [];
  function append(text) {
    const last = text.lastIndexOf("\n");
    column = last < 0 ? column + text.length : text.length - last;
    code += text;
  }
  function copy(end) {
    for (const part of source.slice(offset, end).split(/(\n)/)) {
      if (!part) continue;
      if (part !== "\n") {
        const original = point(offset, part.length);
        segments.push({ source: original, lowered: { ...original, column } });
      }
      append(part);
      offset += part.length;
    }
  }
  for (const e of edits) {
    copy(e.a);
    append(e.text);
    offset = e.b;
  }
  copy(source.length);
  return { code, diagnostics, segments, graphs };
}
