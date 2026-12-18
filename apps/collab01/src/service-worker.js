/// <reference types="@sveltejs/kit" />
/// <reference lib="webworker" />
import { base, build, files, prerendered, version } from '$service-worker';
import { serveOffline } from '@simple-todo/offline/service-worker.js';

// collab01 without a network: the app itself, served from this browser.
//
// The chapter links a web app manifest, so a browser offers to install it, and
// with "Keep in this browser" the list behind the three words is in IndexedDB.
// What a reload without a network lacked was the app that reads it.
//
// How a request is answered is the same in every chapter and lives in
// @simple-todo/offline. collab01 leaves nothing of its build on the network:
// it has no film and no code that only a remote service can use.
serveOffline(self, { chapter: 'collab01', base, build, files, prerendered, version });
