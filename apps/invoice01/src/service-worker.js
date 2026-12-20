/// <reference types="@sveltejs/kit" />
/// <reference lib="webworker" />
import { base, build, files, prerendered, version } from '$service-worker';
import { serveOffline } from '@simple-todo/offline/service-worker.js';

// invoice01 without a network: the app itself, served from this browser.
//
// The chapter says an invoice is written, issued, exported and cancelled
// offline, and all of that is decided on this device: the number comes from
// the identity's own series, the PDF is drawn here, and the list is kept here.
// What a reload without a network lacked was the app that does it.
//
// How a request is answered is the same in every chapter and lives in
// @simple-todo/offline. invoice01 leaves nothing of its build on the network:
// the fonts the PDF is drawn with are part of the build, and are fetched ahead
// with it.
serveOffline(self, { chapter: 'invoice01', base, build, files, prerendered, version });
