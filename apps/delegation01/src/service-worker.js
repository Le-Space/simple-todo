/// <reference types="@sveltejs/kit" />
/// <reference lib="webworker" />
import { base, build, files, prerendered, version } from '$service-worker';
import { serveOffline } from '@simple-todo/offline/service-worker.js';

// delegation01 without a network: the app itself, served from this browser.
//
// The chapter links a web app manifest, so a browser offers to install it, and
// a delegation is decided on this device: it is a field on the todo, and
// whether it still holds is worked out by whoever reads the list. What a
// reload without a network lacked was the app that does the reading.
//
// How a request is answered is the same in every chapter and lives in
// @simple-todo/offline. delegation01 leaves nothing of its build on the
// network: it has no film and no code that only a remote service can use.
serveOffline(self, { chapter: 'delegation01', base, build, files, prerendered, version });
