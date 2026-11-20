---
title: Kitchen sink
tags: [fixture, markdown]
draft: false
---

# Kitchen sink

A fixture covering every markdown construct margin needs to render and map back to source.

## Inline formatting

Plain text with *emphasis*, _underscore emphasis_, **strong**, __underscore strong__, ***both at once***, ~~strikethrough~~, and `inline code`. Nesting works too: **bold with *italic* and `code` inside**.

Escapes like \*not emphasis\*, \_not underscore\_, \`not code\`, \# not a heading, and a literal backslash \\ survive rendering.

Entities: &amp; &copy; &lt;tag&gt; &quot;quoted&quot; &#169; &#x1F600; and a non-breaking&nbsp;space.

Links: [inline link](https://example.com "Example title"), [relative doc](./demo.md), [reference link][ref], <https://autolink.example.com>, and a bare URL www.example.org.

[ref]: https://example.com/reference "Reference title"

Line one ends with two spaces for a hard break  
line two follows the break.\
Line three after a backslash break.

Emoji and CJK: 🎉 café naïve – “curly quotes” … 日本語のテキスト、中文文本，한국어 텍스트. Surrogates 𝒳 and 👩‍👩‍👧 family.

## Lists

- First bullet
- Second bullet with **bold**
  - Nested bullet
  - Another nested bullet
    - Deeply nested with `code`
- Third bullet

1. Ordered one
2. Ordered two
   1. Nested ordered
   2. Nested ordered again
3. Ordered three

7. Starts at seven
8. Then eight

- [ ] Unchecked task
- [x] Checked task with *emphasis*
- [ ] Another task

* Loose list item one

* Loose list item two with a second paragraph.

  The second paragraph of the loose item.

## Blockquotes

> A single-line quote.

> A multi-line quote that wraps
> onto a second line with **strong** text
> and a third line.
>
> > A nested quote inside it.
> > With two lines.
>
> Back to the outer quote.

## Code

```ts
// fenced code with a language
export function add(a: number, b: number): number {
  return a + b; // <not html>
}
```

```
fenced code without a language
  keeps   its   spacing
```

    indented code block
    second line of indented code

~~~python
def greet(name):
    return f"hello {name}"
~~~

## Tables

| Feature | Status | Notes |
| :------ | :----: | ----: |
| **Bold** cell | `code` | [link](https://example.com) |
| Escaped \| pipe | ✅ | *italic* text |
| Plain | ❌ | last row |

## HTML

<details>
<summary>Click to expand</summary>

Hidden content with **markdown** inside.

</details>

<div align="center">
  <strong>Raw HTML block</strong> with <em>inline</em> tags.
</div>

Inline <kbd>Ctrl</kbd>+<kbd>C</kbd> and <mark>marked</mark> text.

<!-- an html comment that should not render -->

## Footnotes

Here is a sentence with a footnote.[^1] And another one.[^note]

[^1]: The first footnote.
[^note]: A named footnote with `code` and *emphasis*.

## Images

![Alt text for a relative image](./images/diagram.png "Diagram title")

![Remote image](https://example.com/logo.png)

## Thematic break

Above the rule.

---

Below the rule.

## Long paragraph

Lorem ipsum dolor sit amet, consectetur adipiscing elit, sed do eiusmod tempor incididunt ut labore et dolore magna aliqua. Ut enim ad minim veniam, quis nostrud exercitation ullamco laboris nisi ut aliquip ex ea commodo consequat. Duis aute irure dolor in reprehenderit in voluptate velit esse cillum dolore eu fugiat nulla pariatur. Excepteur sint occaecat cupidatat non proident, sunt in culpa qui officia deserunt mollit anim id est laborum. Sed ut perspiciatis unde omnis iste natus error sit voluptatem accusantium doloremque laudantium, totam rem aperiam, eaque ipsa quae ab illo inventore veritatis et quasi architecto beatae vitae dicta sunt explicabo.

Setext heading level one
========================

Setext heading level two
------------------------

### Heading with `code` and *emphasis*

#### Level four

##### Level five

###### Level six

Final paragraph.
