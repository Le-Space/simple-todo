/// <reference types="@sveltejs/kit" />
/// <reference lib="webworker" />
import { base, build, files, prerendered, version } from '$service-worker';
import { serveOffline } from '@simple-todo/offline/service-worker.js';

// archived01 without a network: the app itself, served from this browser.
//
// The chapter links a web app manifest, so a browser offers to install it, and
// its list, the keys that seal it and its passkey are on this device. What a
// reload without a network lacked was the app that puts them together. The
// archive is the other half of the chapter and is not kept here: an increment
// goes to a store, and a store on the network is reached or it is not.
//
// How a request is answered is the same in every chapter and lives in
// @simple-todo/offline. archived01 leaves nothing of its build on the network.
// The page's policy allows the worker (`worker-src 'self'`, svelte.config.js),
// and the worker asks for nothing but this origin's own files.
serveOffline(self, { chapter: 'archived01', base, build, files, prerendered, version });
