// Everything the CodeMirror engine (ui/cm-editor.js) uses, exposed as window.CM.
export { EditorState, StateField, StateEffect, RangeSetBuilder, EditorSelection, Prec, Compartment } from '@codemirror/state';
export { EditorView, Decoration, WidgetType, ViewPlugin, keymap, drawSelection, placeholder } from '@codemirror/view';
export { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
export { syntaxTree, ensureSyntaxTree, syntaxHighlighting, HighlightStyle } from '@codemirror/language';
export { markdown, markdownLanguage, markdownKeymap } from '@codemirror/lang-markdown';
export { Strikethrough, Table, TaskList, Autolink } from '@lezer/markdown';
