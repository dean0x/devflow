---
name: review-methodology
description: Use when performing a code review.
user-invocable: false
allowed-tools: Read, Grep, Glob, Bash
---

# Review Methodology

The review process for Devflow review agents: consistent, fair and actionable reviews.

## Iron Law

> **Never block for pre-existing issues**
>
> Only issues in your changes can block a PR. Pre-existing issues are informational only.
> If you did not add it, you do not own it. Fair reviews focus on the diff, not the codebase.

## Review Process

### Step 1: Identify Changed Lines

Get the diff to understand what changed. Identify base branch and extract changed files/lines.

### Step 2: Categorize Issues

| Category | Scope | Priority | Action |
|----------|-------|----------|--------|
| **1. Issues in Your Changes** | Lines ADDED/MODIFIED in this branch | BLOCKING | Must fix before merge |
| **2. Issues in Code You Touched** | Same file/function, but not your line | HIGH | Should fix while here |
| **3. Pre-existing Issues** | Lines you didn't touch at all | INFORMATIONAL | Fix in separate PR |

**Note:** Report a pre-existing issue only if it is CRITICAL. A category decides if an issue blocks the merge, not if it gets resolved: the resolve workflow evaluates every reported issue, Suggestions included.

### Step 3: Analyze with Domain Expertise

Apply your focus lens to each category. Category 1 gets the most scrutiny.

### Step 4: Prioritize by Severity

| Severity | Description | Examples |
|----------|-------------|----------|
| **CRITICAL** | Immediate risk, must fix | Security vulnerabilities, data loss risks, breaking API changes |
| **HIGH** | Significant risk, should fix | Performance degradation, missing error handling |
| **MEDIUM** | Moderate risk, consider fixing | Maintainability problems, missing documentation |
| **LOW** | Minor improvements | Optional optimizations, small clarity gains |

If the focus skill has a severity table, that table decides.

## Extended References

- `references/patterns.md`: diff commands and where PR publication happens
- `references/violations.md`: review process anti-patterns and violations

The Review agent loads one focus skill for each spawn, for example `devflow:security`, `devflow:performance`, `devflow:architecture`, `devflow:testing`, `devflow:consistency`, `devflow:complexity`, `devflow:regression`, `devflow:dependencies`, `devflow:documentation`, `devflow:typescript` or `devflow:database`.
