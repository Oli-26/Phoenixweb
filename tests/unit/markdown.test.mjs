import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderMarkdown, markdownToPlain } from '../../js/utils/markdown.js';

test('renderMarkdown: empty input returns empty string', () => {
    assert.equal(renderMarkdown(''), '');
    assert.equal(renderMarkdown(null), '');
    assert.equal(renderMarkdown(undefined), '');
});

test('markdownToPlain: empty input returns empty string', () => {
    assert.equal(markdownToPlain(''), '');
    assert.equal(markdownToPlain(null), '');
});

test('renderMarkdown: headings are level-shifted (# -> h3)', () => {
    assert.equal(renderMarkdown('# Title'), '<h3>Title</h3>');
    assert.equal(renderMarkdown('###### Deep'), '<h6>Deep</h6>');
});

test('renderMarkdown: paragraphs join soft breaks with <br>', () => {
    assert.equal(renderMarkdown('line one\nline two'), '<p>line one<br>line two</p>');
});

test('renderMarkdown: lists', () => {
    assert.equal(renderMarkdown('- a\n- b'), '<ul><li>a</li><li>b</li></ul>');
    assert.equal(renderMarkdown('1. a\n2. b'), '<ol><li>a</li><li>b</li></ol>');
});

test('renderMarkdown: blockquote and horizontal rule', () => {
    assert.equal(renderMarkdown('> quoted'), '<blockquote>quoted</blockquote>');
    assert.equal(renderMarkdown('---'), '<hr>');
});

test('renderMarkdown: inline formatting', () => {
    assert.equal(renderMarkdown('**bold** and *em* and `code`'),
        '<p><strong>bold</strong> and <em>em</em> and <code>code</code></p>');
});

test('renderMarkdown: escapes HTML in text (XSS)', () => {
    assert.equal(renderMarkdown('<script>alert(1)</script>'),
        '<p>&lt;script&gt;alert(1)&lt;/script&gt;</p>');
    assert.ok(!renderMarkdown('<img src=x onerror=alert(1)>').includes('<img'));
});

test('renderMarkdown: hand-typed <br> is honoured, nothing else', () => {
    assert.equal(renderMarkdown('a<br>b'), '<p>a<br>b</p>');
    assert.equal(renderMarkdown('a<br/>b'), '<p>a<br>b</p>');
});

test('renderMarkdown: links with safe hrefs only', () => {
    assert.equal(renderMarkdown('[ok](https://x.com)'),
        '<p><a href="https://x.com" target="_blank" rel="noopener noreferrer">ok</a></p>');
    // safeHref rejects the javascript: URL, so only the label survives — and the
    // whole URL is consumed, including its nested parens, so nothing leaks out.
    assert.equal(renderMarkdown('[bad](javascript:alert(1))'), '<p>bad</p>');
    assert.equal(renderMarkdown('[bad](javascript:alert)'), '<p>bad</p>');
    assert.equal(renderMarkdown('[mail](mailto:a@b.c)'),
        '<p><a href="mailto:a@b.c" target="_blank" rel="noopener noreferrer">mail</a></p>');
});

test('markdownToPlain: strips syntax to plain text', () => {
    assert.equal(markdownToPlain('# Head\n\n- **a** and [l](https://x.com)'),
        'Head a and l');
    assert.equal(markdownToPlain('a<br>b'), 'a b');
});

test('renderMarkdown: rejects protocol-relative URLs', () => {
    // '//evil.com' would look internal but points at another origin.
    assert.equal(renderMarkdown('[x](//evil.com)'), '<p>x</p>');
    // ...while genuine site-relative paths still link.
    assert.equal(renderMarkdown('[x](/local)'),
        '<p><a href="/local" target="_blank" rel="noopener noreferrer">x</a></p>');
});

test('renderMarkdown: URLs may contain balanced parens', () => {
    assert.equal(renderMarkdown('[wiki](https://en.wikipedia.org/wiki/Foo_(bar))'),
        '<p><a href="https://en.wikipedia.org/wiki/Foo_(bar)" target="_blank" ' +
        'rel="noopener noreferrer">wiki</a></p>');
});

test('markdownToPlain: strips links whose URL contains parens', () => {
    assert.equal(markdownToPlain('see [wiki](https://en.wikipedia.org/wiki/Foo_(bar)) here'),
        'see wiki here');
});
