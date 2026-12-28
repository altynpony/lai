# Security

## Report a problem privately

If you found a way in which this plugin could expose somebody's recordings,
transcripts, sign-in or files, or run something it should not, please do not
open a public issue.

Use GitHub's private report instead: open the
[Security tab](https://github.com/altynpony/lai/security) of this repository
and select **Report a vulnerability**. Only the maintainers see it.

If that button is not there, write to the Laicut team through
https://www.laicut.com and say only that you have a security report for the
Claude plugin. They will give you a private way to send the details.

Please include what you did, what happened, the version of the plugin
(`claude plugin list` shows it) and your system. Do not include real
recordings, transcripts, access keys or anything from a `.laicut` folder; a
small made-up example is enough.

## What this covers

- The plugin in `plugins/laicut`: its scripts, its instructions for Claude and
  the two installer scripts for Node.js and FFmpeg.
- The files of this repository.

A problem in the Laicut website, the Editor or your account goes to the
Laicut team through https://www.laicut.com.

## Which version is supported

The newest version in this repository. Update first, then check whether the
problem is still there.

## What the plugin is meant to do

So that you can tell a bug from the design:

- It talks to `api.laicut.com` and to the upload storage that Laicut names
  for each upload, and to no other host. The installer scripts download
  Node.js and FFmpeg from the hosts named in the plugin's README and check
  each download against a checksum written in the script.
- Original video files are never uploaded by the plugin.
- The sign-in and the access keys are kept in `.laicut` in the home folder,
  for the owner only, and not in the project folder. Cowork is the
  exception: it forgets its home folder, so there they are kept in the
  project folder, in `.laicut/`.
- It installs nothing without a yes from the person, and never asks for a
  password or a key in the chat.
