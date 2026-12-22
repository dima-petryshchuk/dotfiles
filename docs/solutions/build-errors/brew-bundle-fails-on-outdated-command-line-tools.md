---
title: darwin-rebuild leaves brews uninstalled when Command Line Tools are older than macOS
date: 2026-12-22
category: build-errors
module: homebrew (nix-homebrew)
problem_type: build_error
component: tooling
severity: medium
symptoms:
  - "rebuild.sh ends with `brew bundle` failed! N Brewfile dependencies failed to install"
  - "a new brew in configuration.nix is in the generated Brewfile and its tap is added, but the binary is not on PATH"
  - "casks such as claude-code@latest stop upgrading"
  - "brew install prints: Error: Your Command Line Tools are too outdated"
root_cause: incomplete_setup
resolution_type: environment_setup
tags: [homebrew, nix-homebrew, xcode-clt, softwareupdate, disk-space]
---

# darwin-rebuild leaves brews uninstalled when Command Line Tools are older than macOS

## Problem

After a macOS major upgrade, Homebrew refuses every install and upgrade until the Apple Command Line Tools
(CLT) match the new macOS. `darwin-rebuild switch` still applies the rest of the system, so the failure is
easy to miss in the rebuild output.

## Symptoms

- The rebuild log ends with "`brew bundle` failed! N Brewfile dependencies failed to install" and lines like
  "Upgrading claude-code@latest has failed!".
- A brew added to `homebrew.brews` is in the applied system's Brewfile, and its tap shows in `brew tap`,
  but `which <tool>` finds nothing.
- `brew install <formula>` stops at `Error: Your Command Line Tools are too outdated.`

## What Didn't Work

- Reading the rebuild's tail only: the CLT message appears once per failing item, mixed in with nix-homebrew's
  "Tier 3 configuration" warning, so it reads like noise.
- `softwareupdate --install` on a nearly full disk: the CLT update needs about 9 GB free and refuses with
  "Not enough free disk space".

## Solution

1. Confirm the mismatch:
   ```sh
   pkgutil --pkg-info=com.apple.pkg.CLTools_Executables | grep version   # e.g. 26.x on macOS 27
   sw_vers -productVersion
   softwareupdate --list | grep -i "command line"
   ```
2. Free about 10 GB if needed (`df -h /System/Volumes/Data`). Big, safe wins on this machine were unused
   Ollama models, `docker image prune -a`, `docker builder prune -af`, and old nix generations.
3. Install the CLT label that `softwareupdate --list` printed, then rebuild:
   ```sh
   sudo softwareupdate --install "Command Line Tools for Xcode 27.3-27.3"
   ./rebuild.sh
   ```
   The install prints nothing for several minutes after "Installing ...". It is working if
   `system_installd` uses CPU and `/var/log/install.log` keeps moving; do not interrupt it.

## Why This Works

Homebrew checks that the CLT version matches the running macOS before any install or upgrade, and only on
Tier 3 setups like nix-homebrew does it refuse outright rather than build anyway. The nix side of the rebuild
does not depend on CLT, so only the Homebrew step fails.

## Prevention

- After any macOS major upgrade, update the CLT before the next `rebuild.sh`.
- Check the end of `logs/rebuild-*.log` for "`brew bundle` failed" after each rebuild, not only the exit status.
- `rebuild.sh` runs `nix-collect-garbage --delete-older-than 14d` after each switch, so old generations no longer
  eat the disk space an OS or CLT update needs.
