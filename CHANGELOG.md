# Changelog

## 0.3.2 (2026-12-27)


### Fixes

* **agents:** keep the protection when a task is handed over
* **cost:** count long Haiku prompts at their price, and add the 5.6 models

## 0.3.1 (2026-12-27)


### Fixes

* **backup:** retry at night and show an alert when backups stop

## 0.3.0 (2026-12-27)


### ⚠ BREAKING CHANGES

* the npm commands are now preview, screenshots, restore, new-harness and forgot-password. Harnesses live in `harnesses/<id>/harness.ts` instead of `harnais/<id>/harnais.ts`: move your own there. The internal API routes (`/api/...`) are in English.

### Features

* **docs:** move the documentation to English
* **languages:** make English the source language


### Fixes

* **mail:** never replace a deleted attachment with another file


### Refactoring

* rename the code to English

## 0.2.0 (2026-12-27)


### Features

* **langues:** make Ava available in English and prepare for other languages

## 0.1.0 (2026-12-26)


### Features

* rename Hive to Ava and automate releases with Release Please

## About this changelog

Ava's versions start with the move from Hive. The history of this repository starts at 0.3.2: the versions before it have
no tag and no commit here.
