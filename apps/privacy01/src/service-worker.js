/// <reference types="@sveltejs/kit" />
/// <reference lib="webworker" />
import { base, build, files, prerendered, version } from '$service-worker';
import { serveOffline } from '@simple-todo/offline/service-worker.js';

// privacy01 without a network: the app itself, served from this browser.
//
// The chapter links a web app manifest, so a browser offers to install it, and
// a sealed list is read on this device: its entries and its keys are kept here
// (src/lib/database-keys.js), and no peer is asked for either. What a reload
// without a network lacked was the app that puts the two together.
//
// How a request is answered is the same in every chapter and lives in
// @simple-todo/offline. privacy01 leaves nothing of its build on the network:
// it has no film and no code that only a remote service can use.
serveOffline(self, { chapter: 'privacy01', base, build, files, prerendered, version });
