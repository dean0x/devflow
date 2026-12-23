# Accessibility Detection Patterns

Grep and regex patterns for detecting accessibility issues. Use with `Grep` tool.

## Keyboard Access Issues

```bash
# onClick without keyboard handler
rg 'onClick=\{[^}]+\}' -g '*.tsx' | rg -v 'onKeyDown|onKeyPress|onKeyUp|<button|<a '

# Non-focusable interactive elements
rg '<(div|span)\s+[^>]*onClick' -g '*.tsx'

# tabIndex with positive values (breaks natural order)
rg 'tabIndex=\{?[1-9]' -g '*.tsx'

# Drag-only interactions
rg 'onDrag(Start|End|Over)' -g '*.tsx' | rg -v 'onKey'
```

## Missing Labels

```bash
# Input without id (likely missing label association)
rg '<input[^>]*>' -g '*.tsx' | rg -v 'id='

# Button with only icon (no text or aria-label)
rg '<button[^>]*>\s*<[A-Z][a-zA-Z]*Icon' -g '*.tsx' | rg -v 'aria-label'

# Image without alt
rg '<img[^>]*>' -g '*.tsx' | rg -v 'alt='

# Links without text content
rg '<a[^>]*>\s*<(img|[A-Z])' -g '*.tsx' | rg -v 'aria-label'
```

## ARIA Misuse

```bash
# Redundant role on semantic elements
rg '<button[^>]*role="button"' -g '*.tsx'
rg '<nav[^>]*role="navigation"' -g '*.tsx'
rg '<a[^>]*role="link"' -g '*.tsx'

# aria-hidden on focusable elements
rg 'aria-hidden="true"[^>]*(tabIndex|onClick|href)' -g '*.tsx'

# Missing required ARIA attributes
rg 'role="slider"' -g '*.tsx' | rg -v 'aria-value(now|min|max)'
rg 'role="checkbox"' -g '*.tsx' | rg -v 'aria-checked'
rg 'role="tab"' -g '*.tsx' | rg -v 'aria-selected'
```

## Focus Management Issues

```bash
# Focus removal (outline: none without replacement)
rg 'outline:\s*none' --type css | rg -v 'focus-visible|focus-ring'

# Dialogs without role or aria-modal
rg 'modal|dialog' -g '*.tsx' -i | rg -v 'role="dialog"|aria-modal'

# Missing escape key handler in modals
rg '(Modal|Dialog|Popup)' -g '*.tsx' | rg -v 'Escape|onKeyDown'
```

## Color and Contrast

```bash
# Light gray text (potential contrast issue)
rg 'color:\s*#[a-fA-F0-9]{3,6}' --type css | rg -i '(#[cdef]{3}|#[cdef]{6})'

# Color-only indicators
rg 'color.*error|color.*success|color.*warning' --type css -i

# Placeholder as only label indicator
rg '<input[^>]*placeholder=' -g '*.tsx' | rg -v '<label|aria-label'
```

## Form Issues

```bash
# Missing error association
rg 'aria-invalid' -g '*.tsx' | rg -v 'aria-describedby'

# Form without noValidate (may conflict with custom validation)
rg '<form[^>]*>' -g '*.tsx' | rg 'onSubmit' | rg -v 'noValidate'

# Submit button without type
rg '<button[^>]*>Submit' -g '*.tsx' | rg -v 'type="submit"'
```

## Motion Issues

```bash
# Animation without reduced motion check
rg 'animation(-duration)?:' --type css | rg -v 'prefers-reduced-motion'

# Transition without reduced motion check
rg 'transition(-duration)?:' --type css | rg -v 'prefers-reduced-motion'

# Autoplay video/audio
rg '<(video|audio)[^>]*autoPlay' -g '*.tsx'

# Infinite animation loops
rg 'animation:.*infinite' --type css
```

## Touch Target Issues

```bash
# Small fixed dimensions
rg '(width|height):\s*(1[0-9]|2[0-9]|3[0-9])px' --type css

# Icon buttons without adequate sizing
rg '\.icon(-btn|Button)' --type css -A5 | rg '(width|height)'
```

## Screen Reader Issues

```bash
# Generic link text
rg '>click here<|>here<|>read more<|>learn more<' -g '*.tsx' -i

# aria-label duplicating visible text
rg 'aria-label="([^"]+)"[^>]*>\1<' -P -g '*.tsx'

# Missing landmark regions
rg '<div[^>]*class="(header|footer|nav|sidebar|main)"' -g '*.tsx' | rg -v 'role='
```

## Live Region Issues

```bash
# Dynamic content without aria-live
rg '(loading|spinner|toast|notification|alert)' -g '*.tsx' -i | rg -v 'aria-live|role="alert"|role="status"'

# Missing aria-atomic on live regions
rg 'aria-live=' -g '*.tsx' | rg -v 'aria-atomic'
```

## Semantic HTML Issues

```bash
# Div/span used instead of semantic elements
rg '<div[^>]*role="(button|link|navigation|main|banner|contentinfo)"' -g '*.tsx'
rg '<span[^>]*role="(button|link)"' -g '*.tsx'

# Heading level skips (partial detection)
rg '<h[1-6]' -g '*.tsx'

# List items outside lists
rg '<li[^>]*>' -g '*.tsx' | rg -v '<ul|<ol'
```

## Testing Commands

```bash
# Full accessibility audit on changed files
git diff --name-only HEAD~1 | xargs -I{} rg -l 'onClick|<input|<button|<a ' {} 2>/dev/null

# Count potential issues by category
echo "=== Potential Keyboard Issues ==="
rg '<(div|span)\s+[^>]*onClick' -g '*.tsx' -c

echo "=== Potential Label Issues ==="
rg '<input[^>]*>' -g '*.tsx' | rg -v 'id=' | wc -l

echo "=== Potential ARIA Issues ==="
rg '<button[^>]*role="button"' -g '*.tsx' -c
```
