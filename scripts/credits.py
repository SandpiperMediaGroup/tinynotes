#!/usr/bin/env python3
"""Writes THIRD-PARTY-NOTICES.txt: everyone whose code is in the TinyNotes downloads, and their licenses.

Run it after changing a dependency:  python3 scripts/credits.py
CI runs it with --check, which fails when the file is out of date.

Rust packages come from both Cargo.lock files, for the systems TinyNotes is released on, so the result is
the same on every computer. What Cargo doesn't know about (CodeMirror, ONNX Runtime, WebView2's loader,
Microsoft's runtime files) is listed in OTHERS below, with its license text in licenses/."""
import collections, json, re, subprocess, sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / 'THIRD-PARTY-NOTICES.txt'
MAC, INTEL, WINDOWS = 'aarch64-apple-darwin', 'x86_64-apple-darwin', 'x86_64-pc-windows-msvc'
PROGRAMS = [('Cargo.toml', [MAC, INTEL, WINDOWS]), ('speech/Cargo.toml', [MAC, WINDOWS])]
LICENSE_FILE = re.compile(r'^(licen[cs]e|copying|notice|copyright|unlicense)', re.I)
LINE = '=' * 80

MIT = """Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE."""

# Not in Cargo: (name, what it does here, license, link, files in licenses/).
OTHERS = [
    ('CodeMirror 6 and Lezer', 'the editor (ui/vendor/codemirror.js)', 'MIT', 'https://codemirror.net', ['codemirror.txt']),
    ('ONNX Runtime', 'runs the speech model', 'MIT', 'https://github.com/microsoft/onnxruntime', ['onnxruntime.txt', 'onnxruntime-third-party.txt']),
    ('Microsoft WebView2 loader', 'opens the windows on Windows', 'BSD-3-Clause', 'https://www.nuget.org/packages/Microsoft.Web.WebView2', ['webview2.txt']),
    ('Microsoft Visual C++ runtime', 'msvcp140.dll, msvcp140_1.dll, vcruntime140.dll and vcruntime140_1.dll in the Windows downloads',
     'Microsoft Software License Terms', 'https://visualstudio.microsoft.com/license-terms/', ['visual-cpp-runtime.txt']),
    ('Rust standard library', 'part of every Rust program', 'MIT OR Apache-2.0', 'https://www.rust-lang.org', ['rust.txt']),
]


def tidy(text):
    return '\n'.join(l.rstrip() for l in text.replace('\r\n', '\n').replace('\f', '').strip('\n\ufeff').split('\n'))


def packages():
    found = {}
    for manifest, targets in PROGRAMS:
        for target in targets:
            run = subprocess.run(['cargo', 'metadata', '--locked', '--format-version', '1', '--manifest-path', str(ROOT / manifest),
                                  '--filter-platform', target], stdout=subprocess.PIPE, check=True)
            meta = json.loads(run.stdout)
            by_id = {p['id']: p for p in meta['packages']}
            deps = {n['id']: [d['pkg'] for d in n['deps'] if any(k['kind'] is None for k in d['dep_kinds'])] for n in meta['resolve']['nodes']}
            todo, seen = [meta['resolve']['root']], set()
            while todo:
                i = todo.pop()
                # Macros run while building and aren't in the program.
                if i in seen or any('proc-macro' in t['kind'] for t in by_id[i]['targets']): continue
                seen.add(i)
                todo += deps[i]
            for i in seen:
                if by_id[i]['source']: found[by_id[i]['name'], by_id[i]['version']] = by_id[i]
    return [found[k] for k in sorted(found)]


def texts(p):
    """A package's license texts: its own files, or the standard text where it ships none."""
    folder, name, license = Path(p['manifest_path']).parent, p['name'], p['license'] or ''
    top = sorted(f for f in folder.iterdir() if f.is_file() and LICENSE_FILE.match(f.name))
    choice = 'AND' not in license and re.search(r'\bMIT\b', license)
    if choice and (mit := [f for f in top if 'MIT' in f.name.upper()]): top = mit
    elif not choice:  # code from others inside it, such as a C library, has files of its own
        top += sorted(f for f in folder.rglob('*') if f.is_file() and f.parent != folder and LICENSE_FILE.match(f.name) and f.suffix.lower() in ('', '.txt', '.md'))
    if top: return [tidy(f.read_text('utf-8', 'replace')) for f in top]
    who = ', '.join(re.sub(r'\s*<.*?>', '', a) for a in p['authors']) or f'The {name} authors'
    if choice: return [f'Copyright (c) {who}\n\n{MIT}']
    for spdx in ('MPL-2.0', 'BSL-1.0', 'BSD-3-Clause'):
        if license == spdx: return [f'Copyright (c) {who}\n\n' + tidy((ROOT / f'licenses/{spdx}.txt').read_text('utf-8'))]
    sys.exit(f'{name} {p["version"]} ({license}) ships no license text. Add one to licenses/ and to texts() in scripts/credits.py.')


def build():
    rust = packages()
    out = ['Open source credits for TinyNotes', '',
           'TinyNotes is made with the work of many other people. This file lists it, with the licenses it comes under.',
           "TinyNotes itself is under the GNU AGPL v3 (LICENSE), with one addition (LICENSE-EXCEPTION.md).", '',
           'The speech model isn\'t part of TinyNotes. It is downloaded when you ask for it: Parakeet TDT 0.6B v3 by NVIDIA',
           '(https://huggingface.co/nvidia/parakeet-tdt-0.6b-v3), under CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/),',
           'converted to ONNX and made smaller by Ilya Stupakov (https://huggingface.co/istupakov/parakeet-tdt-0.6b-v3-onnx).', '',
           'Made by scripts/credits.py. Don\'t edit it by hand.', '', LINE, 'What\'s inside', LINE, '']
    for name, what, license, url, _ in OTHERS: out += [f'{name}: {what}', f'  {license}, {url}']
    out += ['', 'Rust packages, each with its license. The source of each is at the link.', '']
    for p in rust: out.append(f'{p["name"]} {p["version"]}: {p["license"]}, https://crates.io/crates/{p["name"]}/{p["version"]}')
    groups, shown = collections.OrderedDict(), {}
    for name, _, _, _, files in OTHERS:
        for f in files: groups.setdefault(tidy((ROOT / 'licenses' / f).read_text('utf-8')), []).append(name)
    for p in rust:
        for t in texts(p):
            key = shown.setdefault(re.sub(r'\s+', ' ', t), t)  # the same text, wrapped differently
            users = groups.setdefault(key, [])
            if (label := f'{p["name"]} {p["version"]}') not in users: users.append(label)
    for text, users in groups.items(): out += ['', LINE, 'License for: ' + ', '.join(users), LINE, '', text]
    return '\n'.join(out) + '\n', len(rust), len(groups)


text, count, licenses = build()
if '--check' in sys.argv:
    if not OUT.exists() or OUT.read_text('utf-8') != text: sys.exit('THIRD-PARTY-NOTICES.txt is out of date. Run: python3 scripts/credits.py')
    print(f'THIRD-PARTY-NOTICES.txt is up to date: {count} Rust packages')
else:
    OUT.write_text(text, 'utf-8', newline='\n')
    print(f'Wrote {OUT.name}: {count} Rust packages, {licenses} license texts')
