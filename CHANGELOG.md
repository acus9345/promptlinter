# Changelog

All notable changes to this project are documented here. This project follows [Semantic Versioning](https://semver.org/).

## [0.1.2] - 2026-12-27

### Fixed

- Handlebars: the helper of a subexpression (`{{#if (eq kind "a")}}`) is no longer reported as an undefined variable, and `{{../name}}`, `{{@root.name}}` and partial arguments count as uses.
- Jinja: `range()`, `dict()`, `namespace()` and the other built-in functions aren't undefined variables, `{{ a if b else c }}` and `{{ a ~ b }}` are recognised as Jinja, and `{% if(x) %}` and `{% call(x) f(y) %}` open a block.
- `${...}` placeholders can contain braces, as in `${JSON.stringify({ a })}`.
- Frontmatter variable lists can span several lines, the way formatters write long ones. Before, every variable was reported as undefined.
- Long lines with many unclosed tags are linted at once (100 KB took up to a minute).

## [0.1.1] - 2026-12-21

### Fixed

- Template syntax detection: quoted arguments, Handlebars block params and tags containing quotes no longer make a file look like Jinja, and `{x}` / `${x}` placeholders are no longer reported inside `{{ }}` tags.
- Tag scanning finds the real closing delimiter when a tag contains quoted text.
- Directory ignore globs also match the directory itself, so ignored folders are skipped instead of walked.

## [0.1.0] - 2026-10-20

### Added

- `promptlinter` CLI with stylish, JSON and GitHub Actions output, `--var`/`--vars`, `--syntax`, `--max-tokens`, `--max-warnings`, `--quiet`, `--stdin` and `--rules`.
- 19 rules for template syntax, variables, structure, content and style.
- Mustache, Handlebars, Jinja, f-string / LangChain and `${js}` placeholders, detected per file.
- Variables from frontmatter (`variables`, `input_variables`, Prompty `inputs`), the CLI or the config.
- Config files with `include`, `ignore`, `rules` and per-file `overrides`; inline `promptlinter-disable` comments.
- `lint()`, `lintFiles()`, `loadConfig()`, `defineConfig()` and the formatters as a library.

[0.1.0]: https://github.com/acus9345/promptlinter/releases/tag/v0.1.0
