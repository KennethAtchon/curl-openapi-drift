# curl examples vs OpenAPI: a small drift checker

**Provisional.** Read these limits before you rely on it:

- **Known false match, not fixed:** if an operation in your spec is itself a `$ref` (`"get": { "$ref": … }`), it is read as having no parameters. Its examples can show as a match when they should be unverified.
- It has never been run on a real API's docs. Other false matches may exist.

Reads `curl` examples in Markdown and checks them against an OpenAPI 3.x JSON file. It never runs a command, never expands a variable or alias, and never uses the network.

```text
$ node src/cli.ts --spec openapi.json docs/

MISMATCH    docs/rates.md:8  POST https://api.parcel.example/v1/rates
            POST is not in the spec for /rates (it has: GET). -d makes curl send POST; add -G to send it as a query
```

Needs Node 22.18 or later (it runs the TypeScript directly). Nothing to install. Try `npm run demo` and `npm test`.

## What it checks

- **Path**, including server base paths, path templates, fixed-before-templated matching and `../`
- **Server**, including the allowed values of server variables, and servers set on a path or a single operation
- **Method**, including the one curl picks for you (`-d` means POST, `-I` means HEAD). `-X post` is a mismatch, because curl sends it in lower case
- **Query names:** unknown, misspelled or missing required ones
- **Unquoted `&`** in a URL, which makes the shell drop the rest of the query

## Three results, not two

| Result | Meaning | Exit code |
|---|---|---|
| match | Method, path and query names agree with the spec | 0 |
| MISMATCH | The example and the spec disagree | 1 |
| unverified | It could not be decided, with the reason | 3 (0 with `--allow-unverified`) |

Bad input exits 2, including a spec with no paths. Finding no curl examples exits 3, because nothing was verified. `--json` prints everything as data, where a match has the status `ok`.

`--allow-unverified` accepts everything in the next section, so read that list before using it in a build.

## Reported as unverified

**In the example**

- Variables where the spec needs an exact value, or a query built from a variable or file
- A path that some value of its variables could make right, such as `/$VERSION/plants` or `/v1$ENDPOINT`. It is a mismatch only if no value could
- A variable that may hold the path itself: `https://$HOST` with nothing after it, or `https://host$ENDPOINT`
- An unquoted `<id>`, `<10>` or `<$N>`, which the shell reads as a redirect. `"<id>"` in quotes, `{id}`, `:id` and `$ID` are fine
- Unclosed quotes, and an unquoted `(` inside a URL
- `//` in a path, or `../` that would remove a variable
- Curl globbing, `--config` and options it does not know
- `--next`: the whole command gets one line, and none of its requests are checked

**curl it can see but not follow**

- Inside `$(…)`, `<(…)`, an array, or a script passed to another shell (`bash -c`, `ssh`, a heredoc)
- Run through another program or keyword, such as `xargs`, `docker`, `then` or `{`
- Kept in an alias or variable (`alias c=curl`, `CMD="curl …"`), a URL passed to a program named by a variable (`$CURL https://…`), and every `curl` after an alias or function redefines it. A later use of the new name (`c https://…`) gets no line of its own

**In the spec**

- Hosts that are not in `servers`. This includes a host that the spec lists but replaces for that path or operation: it may be out of date or may still work, and the tool cannot tell
- A parameter that cannot be read (external, missing or circular `$ref`, or malformed), because it may be required
- Object parameters spread across the query, when one is used or required
- Two path templates that fit equally well
- HEAD or OPTIONS the spec does not list

## Not checked at all

Headers, authentication, request bodies, responses, and parameter values or types. A match with a body or a variable host says so in a note.

Not supported: YAML specs, Swagger 2.0, and examples in fetch, Python, HTTP or any language other than curl. For a match, a variable in a path is assumed to fill one segment, and so is a server variable with no list of allowed values.

**Known false match, not fixed:** an operation that is itself a `$ref` (`"get": { "$ref": … }`) is read as having no parameters, so its examples can match when they should be unverified.

**Skipped without a message:** curl in fences tagged with another language (including `powershell` and `cmd`), in indented code, in inline code and in HTML. Text that only prints or mentions curl, such as `echo 'curl …'` or `brew install curl`, is not counted as a request.

## Tested

24 Dec 2026, Node 24.14 on one Mac: 25 tests, all on synthetic specs and docs. Five cover the fixtures (6 clean, 8 broken, 11 ambiguous requests). Twenty cover defects from two reviews, including several kinds of false match, and pair most cases with a control. The second review found close variants that the first round of fixes had missed. It has not been run on any real API's docs, so its false-alarm rate is unknown, and more false matches may exist. The core files pass a strict type check; `cli.ts` was not type-checked because Node's type package is not installed.

These are the builder's own results. On this latest build, nobody independent has rerun the test suite or the full set of earlier defect cases.

## Licence

MIT, see `LICENSE`.
