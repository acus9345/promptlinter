import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { lint, type LintOptions } from "../dist/index.js";

/** The rule ids reported for `text`, in order. */
const rules = (text: string, options?: LintOptions) => lint(text, options).map((d) => d.rule);
const only = (text: string, rule: string, options?: LintOptions) => lint(text, options).filter((d) => d.rule === rule);

describe("clean prompts", () => {
  it("reports nothing for a well-formed template", () => {
    const text = [
      "<instructions>",
      "You are a support agent for {{ company }}. Answer the customer's question using the context below.",
      "</instructions>",
      "",
      "<context>",
      "{% for doc in documents %}",
      "- {{ doc.title }}: {{ doc.body | truncate(200) }}",
      "{% endfor %}",
      "</context>",
      "",
      "Question: {{ question }}",
    ].join("\n");
    assert.deepEqual(lint(text, { variables: ["company", "documents", "question"] }), []);
  });
});

describe("syntax rules", () => {
  it("finds unclosed and empty tags", () => {
    assert.deepEqual(rules("Hello {{ name, how are you?"), ["syntax/unclosed-tag"]);
    assert.deepEqual(rules("Hello {{ name {{ other }}"), ["syntax/unclosed-tag"]);
    assert.deepEqual(rules("Hello {{ }} there {{ x }}"), ["syntax/empty-tag"]);
    assert.deepEqual(rules("Total: ${amount"), ["syntax/unclosed-tag"]);
  });

  it("reports positions", () => {
    const [d] = lint("line one\nsay {{ name");
    assert.deepEqual([d!.line, d!.column, d!.endLine], [2, 5, 2]);
  });

  it("checks Handlebars and Mustache blocks", () => {
    assert.deepEqual(rules("{{#if vip}}Hi{{/if}} {{#each items as |item|}}{{item}}{{/each}}"), []);
    assert.deepEqual(rules("{{#if vip}}Hi"), ["syntax/unbalanced-block"]);
    assert.deepEqual(rules("Hi{{/if}}"), ["syntax/unbalanced-block"]);
    assert.deepEqual(rules("{{#each a}}{{#if b}}x{{/each}}"), ["syntax/unbalanced-block"]);
    assert.deepEqual(rules("{{#items}}- {{name}}{{/items}}{{^items}}none{{/items}}"), []);
  });

  it("checks Jinja blocks", () => {
    assert.deepEqual(rules("{% if x %}a{% elif y %}b{% else %}c{% endif %}"), []);
    assert.deepEqual(rules("{% for x in xs %}{{ x }}"), ["syntax/unbalanced-block"]);
    assert.deepEqual(rules("{% if x %}{% endfor %}{% endif %}"), ["syntax/unbalanced-block"]);
    assert.deepEqual(rules("{% else %}"), ["syntax/unbalanced-block"]);
    assert.deepEqual(rules("{% raw %}{{ not a var {% if %}{% endraw %}"), []);
    assert.deepEqual(rules("{% raw %}Use {literal} and ${env}{% endraw %}\nHello {{ name }}", { variables: ["name"] }), []);
    assert.deepEqual(rules("{# a comment #}{% set n = 3 %}{{ n }}"), []);
  });

  it("warns about mixed placeholder styles", () => {
    assert.deepEqual(rules("Hi {{name}}, your order {order_id} shipped."), ["syntax/mixed-delimiters"]);
    assert.deepEqual(rules("Hi ${name}, your order {order_id} shipped."), ["syntax/mixed-delimiters"]);
    // Code examples don't count.
    assert.deepEqual(rules("Hi {{name}}.\n```js\nconst s = `${a}`;\nfn({x})\n```"), []);
    // Unless the syntax is set explicitly.
    assert.deepEqual(rules("Hi {{name}}, order {order_id}.", { syntax: "mustache" }), []);
  });

  it("treats {{ }} as escaped braces in f-string templates", () => {
    const text = 'Return JSON like {{"answer": "..."}} for {question}.';
    assert.deepEqual(rules(text, { syntax: "fstring", variables: ["question"] }), []);
    assert.deepEqual(rules("{question} {other}", { syntax: "fstring", variables: ["question"] }), ["variables/undefined"]);
  });

  it("handles Handlebars block comments, quoted args, and custom block helpers", () => {
    assert.deepEqual(rules("{{!-- ignore {{foo}} and }} --}}Hello {{ name }}", { variables: ["name"] }), []);
    assert.deepEqual(rules("{{!-- {% if demo %} {# note #} --}}Hello {{ name }}", { variables: ["name"] }), []);
    assert.deepEqual(rules("{{! unclosed comment", { variables: ["name"] }), ["syntax/unclosed-tag", "variables/unused"]);
    assert.deepEqual(rules('{{join items sep=", foo"}}', { variables: ["items"] }), []);
    assert.deepEqual(rules('{{join items "|"}}', { variables: ["items"] }), []);
    assert.deepEqual(rules("{{#unless a}}1{{else unless b}}2{{/unless}}", { variables: ["a", "b"] }), []);
    assert.deepEqual(rules("{{helper self=this}}"), []);
    assert.deepEqual(rules("{{#section item}}{{item}}{{/section}}", { variables: ["item"] }), []);
  });

  it("handles Jinja is-not tests, with-equality, import-with-context, and scientific numbers", () => {
    const text = [
      "{% from 'macros.j2' import render with context %}",
      "{% with ok = (a == b) %}",
      "{% if user is not defined %}{{ render(1e5) }}{% endif %}",
      "{% endwith %}",
    ].join("\n");
    assert.deepEqual(rules(text, { variables: ["a", "b", "user"] }), []);
    assert.deepEqual(rules("{# example: ${foo} #}\nHello {{ name }}", { variables: ["name"] }), []);
    assert.deepEqual(rules("Count: ${count + 1e3}", { variables: ["count"] }), []);
    assert.deepEqual(rules('{% set ex = "{{lit}}" %}{{ ex }} {{ "}}" }}'), []);
    assert.deepEqual(rules("{% if cond", { variables: ["cond"] }), ["syntax/unclosed-tag"]);
    assert.deepEqual(rules("{% if cond\nhi{% endif %}", { variables: ["cond"] }), ["syntax/unclosed-tag", "syntax/unbalanced-block"]);
    assert.deepEqual(rules("{% from 'a as b.j2' import helper %}{{ helper() }}"), []);
    assert.deepEqual(rules("{% macro row(item, sep=', ') %}{{ item }}{{ sep }}{% endmacro %}{{ row(x) }}", { variables: ["x"] }), []);
  });
});

describe("variable rules", () => {
  it("reports undefined variables with a suggestion", () => {
    const [d] = only("Hello {{ user_nme }}!", "variables/undefined", { variables: ["user_name"] });
    assert.match(d!.message, /Did you mean "user_name"\?/);
    const [d2] = only("Hello {{ zzz }}!", "variables/undefined", { variables: ["user_name"] });
    assert.match(d2!.message, /declared: user_name/);
  });

  it("reports unused variables", () => {
    assert.deepEqual(rules("Hello {{ name }}", { variables: ["name", "age"] }), ["variables/unused"]);
  });

  it("skips variable checks when nothing is declared", () => {
    assert.deepEqual(rules("Hello {{ anything }}"), []);
  });

  it("understands loop variables, set, macros, filters and attributes", () => {
    const text = [
      "{% macro row(item, sep=', ') %}{{ item.name }}{{ sep }}{% endmacro %}",
      "{% set total = items | length %}",
      "{% for i in items if i.visible %}{{ row(i) }} {{ loop.index }}{% endfor %}",
      "{{ total }} {{ title | default('Untitled') | upper }} {{ user.name is defined }}",
    ].join("\n");
    assert.deepEqual(rules(text, { variables: ["items", "title", "user"] }), []);
  });

  it("does not guess inside Handlebars context blocks", () => {
    const text = "{{#each people}}{{name}} ({{@index}}){{/each}} {{#with author}}{{first}}{{/with}}";
    assert.deepEqual(rules(text, { variables: ["people", "author"] }), []);
    assert.deepEqual(rules("{{#if vip}}{{discount}}{{/if}}", { variables: ["vip"] }), ["variables/undefined"]);
  });

  it("reads Handlebars helpers and hash arguments", () => {
    assert.deepEqual(rules('{{formatDate created "YYYY" tz=zone}}', { variables: ["created", "zone"] }), []);
  });

  it("reads variables from frontmatter, including Prompty inputs", () => {
    const yamlList = "---\nname: greet\nvariables:\n  - name\n  - city\n---\nHi {{ name }} from {{ town }}";
    const r = lint(yamlList);
    assert.deepEqual(r.map((d) => d.rule), ["variables/unused", "variables/undefined"]);
    assert.equal(r[0]!.line, 5); // points at "city" in the frontmatter
    const unusedName = lint("---\nname: greet\nvariables:\n  - name\n  - city\n---\nHi {{ city }}");
    assert.equal(unusedName[0]!.line, 4); // points at "- name", not "name: greet"
    const unindented = "---\nvariables:\n- a # first\n- b\n---\n{{a}} {{b}}";
    assert.deepEqual(rules(unindented), []);
    assert.deepEqual(rules("---\nvariables: [a, b] # inline comment\n---\n{{a}}{{b}}"), []);
    assert.deepEqual(rules("---\n---\nHello {{a}}", { variables: ["a"] }), []);
    const prompty = "---\ninputs:\n  question:\n    type: string\n  context:\n    type: string\n---\n{{question}} {{context}}";
    assert.deepEqual(rules(prompty), []);
    assert.deepEqual(rules("---\nvariables: [a, b]\n---\n{{a}}{{b}}"), []);
  });

  it("flags names that differ only in case or separators", () => {
    assert.deepEqual(rules("{{ userName }} and {{ user_name }}"), ["variables/inconsistent-naming", "variables/similar-names"]);
  });

  it("notes mixed camelCase and snake_case", () => {
    assert.deepEqual(rules("{{ firstName }} {{ last_name }} {{ zip_code }}"), ["variables/inconsistent-naming"]);
  });

  it("works with ${js} placeholders", () => {
    assert.deepEqual(rules("Hi ${user.name}, ${count + 1} items", { variables: ["user", "count"] }), []);
  });
});

describe("structure rules", () => {
  it("finds unbalanced XML sections", () => {
    assert.deepEqual(rules("<context>\nnotes\n</contxt>"), ["structure/unbalanced-xml", "structure/unbalanced-xml"]);
    assert.deepEqual(rules("<a_b>x</a_b> <doc id=\"1\">y</doc> line<br> <img src=x/> a < b > c"), []);
    assert.deepEqual(rules("<rules>\n<rule>one</rule>\n"), ["structure/unbalanced-xml"]);
    // Tags inside code blocks are ignored.
    assert.deepEqual(rules("```html\n<div>\n```"), []);
  });

  it("finds unclosed code fences", () => {
    assert.deepEqual(rules("Example:\n```json\n{}\n"), ["structure/unclosed-code-fence"]);
    assert.deepEqual(rules("```foo``` is inline code, not a fence.\nAnd ``use `TODO` here`` safely."), []);
  });

  it("finds duplicate instructions", () => {
    const d = only("- Always answer in English please.\nOther text here.\n* Always answer in English please.", "structure/duplicate-line");
    assert.equal(d.length, 1);
    assert.equal(d[0]!.line, 3);
    assert.match(d[0]!.message, /line 1/);
    assert.deepEqual(rules("Short line\nShort line"), []);
    // Lines differing only in template tags are not duplicates.
    assert.deepEqual(rules("- Summarize {{ first_doc }} in one clear paragraph.\n- Summarize {{ second_doc }} in one clear paragraph."), []);
    assert.deepEqual(rules("- Summarize {{ first_doc }} in one clear paragraph.\n- Summarize {{ first_doc }} in one clear paragraph."), ["structure/duplicate-line"]);
  });
});

describe("content rules", () => {
  it("reports an empty prompt", () => {
    assert.deepEqual(rules("  \n "), ["content/empty"]);
    assert.deepEqual(rules("---\nvariables: [a]\n---\n"), ["content/empty"]);
  });

  it("finds secrets, even in code blocks", () => {
    assert.deepEqual(rules("Use key " + "sk-proj-" + "abcdefghijklmnopqrstuvwxyz".repeat(2)), ["content/secret"]);
    assert.deepEqual(rules("Use key " + "sk-ant-api03-" + "a".repeat(30)), ["content/secret"]);
    assert.deepEqual(rules("```\nAKIAABCDEFGHIJKLMNOP\n```"), ["content/secret"]);
    assert.deepEqual(rules("ghp_" + "a".repeat(36)), ["content/secret"]);
  });

  it("finds leftover placeholders and TODOs", () => {
    assert.deepEqual(rules("Example: [insert example here]"), ["content/leftover-placeholder"]);
    assert.deepEqual(rules("Sign as <your name>."), ["content/leftover-placeholder"]);
    assert.deepEqual(rules("Sign as <your-name> or <insert_here>."), ["content/leftover-placeholder", "content/leftover-placeholder"]);
    assert.deepEqual(rules("Key: YOUR_API_KEY"), ["content/leftover-placeholder"]);
    assert.deepEqual(rules("Contact <YOUR_EMAIL>"), ["content/leftover-placeholder"]);
    assert.deepEqual(rules("TODO: add examples"), ["content/todo"]);
    assert.deepEqual(rules("Lorem ipsum dolor"), ["content/todo"]);
    assert.deepEqual(rules("Make a todo list."), []);
  });

  it("checks the token budget", () => {
    assert.deepEqual(rules("word ".repeat(100), { maxTokens: 50 }), ["content/token-budget"]);
    assert.deepEqual(rules("word ".repeat(10), { maxTokens: 50 }), []);
  });
});

describe("style rules", () => {
  it("notes shouting", () => {
    assert.deepEqual(rules("You MUST answer briefly."), ["style/shouting"]);
    assert.deepEqual(rules("PLEASE READ THIS CAREFULLY now"), ["style/shouting"]);
    assert.deepEqual(rules("Return JSON via the API."), []);
  });

  it("notes vague wording", () => {
    assert.deepEqual(rules("Try to be concise and add tags, etc."), ["style/vague", "style/vague"]);
  });

  it("notes negative-only instructions", () => {
    assert.deepEqual(rules("- Don't use markdown."), ["style/negative-instruction"]);
    assert.deepEqual(rules("Never guess; say you don't know instead."), []);
  });
});

describe("configuration", () => {
  it("changes severities and turns rules off", () => {
    const text = "You MUST do it. TODO";
    assert.deepEqual(lint(text, { rules: { "style/shouting": "error", "content/todo": "off" } }).map((d) => [d.rule, d.severity]), [["style/shouting", "error"]]);
  });

  it("honours disable comments", () => {
    assert.deepEqual(rules("<!-- promptlinter-disable-next-line content/todo -->\nTODO later\nTODO now"), ["content/todo"]);
    assert.deepEqual(rules("{# promptlinter-disable-next-line #}\nYou MUST. TODO"), []);
    assert.deepEqual(rules("<!-- promptlinter-disable style/shouting -->\nYou MUST.\nIt is CRITICAL."), []);
    assert.deepEqual(rules("<!-- promptlinter-disable -->\n{{ broken"), []);
  });

  it("ignores everything with syntax: none", () => {
    assert.deepEqual(rules("{{ not a tag", { syntax: "none" }), []);
  });
});

describe("auto-detection", () => {
  it("treats {{json}} as escaped braces in LangChain-style templates", () => {
    const text = 'Translate {input_language} to {output_language}.\nRespond like {{"translation": "..."}}.\nText: {text}';
    assert.deepEqual(rules(text, { variables: ["input_language", "output_language", "text"] }), []);
    const nested = 'Respond like {{"answer": "{answer}"}}.';
    assert.deepEqual(rules(nested, { variables: ["answer"] }), []);
  });
});

describe("variables in larger expressions", () => {
  const names = (text: string, variables: string[]) => only(text, "variables/undefined", { variables }).concat(only(text, "variables/unused", { variables })).map((d) => d.message);

  it("knows that a Handlebars subexpression starts with a helper", () => {
    assert.deepEqual(rules('{{#if (eq kind "a")}}x{{/if}} {{#if (or a (not b))}}y{{/if}} {{fmt x=(upper c)}}', { variables: ["kind", "a", "b", "c"] }), []);
    assert.deepEqual(names("{{#if (eq kin 1)}}x{{/if}}", ["kind"]).length, 2);
  });

  it("counts ../, @root and partial arguments as uses", () => {
    assert.deepEqual(rules("{{#each items}}{{name}} {{../title}} {{@root.user}} {{@index}}{{/each}} {{> footer by=author}}", { variables: ["items", "title", "user", "author"] }), []);
  });

  it("knows Jinja's built-in functions", () => {
    assert.deepEqual(rules("{% set ns = namespace(n=0) %}{% for i in range(count) %}{{ i }}{% endfor %}{{ dict(a=1) }}{{ ns.n }}", { variables: ["count"] }), []);
    assert.deepEqual(rules("{{ range }}", { variables: ["ranges"] }).includes("variables/undefined"), true);
  });

  it("reads Jinja expressions without a filter or statement", () => {
    assert.deepEqual(rules('Hi {{ name if name else "there" }}, {{ a ~ b }}', { variables: ["name", "a", "b"] }), []);
    assert.deepEqual(rules("{{#if a}}x{{else if b}}y{{/if}}", { variables: ["a", "b"] }), []);
  });

  it("accepts Jinja keywords that touch a parenthesis", () => {
    assert.deepEqual(rules("{% if(a) %}x{% elif(b) %}y{% endif %}{% call(row) table(rows) %}{{ row.id }}{% endcall %}", { variables: ["a", "b", "rows", "table"] }), []);
  });

  it("finds the end of ${} expressions that contain braces", () => {
    assert.deepEqual(rules('Data: ${fmt({ a: x, b: { c: 1 } })} ${y ?? "}"}', { variables: ["fmt", "x", "y"] }), []);
    assert.deepEqual(rules("Hi ${name and more\nnext }"), ["syntax/unclosed-tag"]);
  });

  it("reads a frontmatter list that spans several lines", () => {
    const body = "---\nHello {{ a }} {{ b }}\n";
    for (const list of ["variables: [\n  a,\n  'b', # last\n]", "variables:\n  [a, b]", "variables:\n  [\n    a,\n    b,\n  ]"]) {
      assert.deepEqual(rules(`---\n${list}\n${body}`), [], list);
    }
    const unused = only("---\nvariables: [\n  a,\n  b\n]\n---\nHello {{ a }}", "variables/unused");
    assert.deepEqual(unused.map((d) => [d.line, d.column]), [[4, 3]]);
  });

  it("stays fast on a long line of unclosed tags", () => {
    const start = performance.now();
    lint("{% if ".repeat(15_000));
    lint(`{{ a }}${" ".repeat(60_000)}x`);
    assert.ok(performance.now() - start < 3000);
  });
});
