/// <reference types="@sveltejs/kit" />
/// <reference lib="webworker" />
import { base, build, files, prerendered, version } from '$service-worker';
import { serveOffline } from '@simple-todo/offline/service-worker.js';

// passkey01 without a network: the app itself, served from this browser.
//
// The chapter links a web app manifest, so a browser offers to install it, and
// a passkey on this device answers without a network. What a reload without
// one lacked was the app that asks it.
//
// How a request is answered is the same in every chapter and lives in
// @simple-todo/offline. passkey01 leaves nothing of its build on the network:
// it has no film and no code that only a remote service can use.
serveOffline(self, { chapter: 'passkey01', base, build, files, prerendered, version });
