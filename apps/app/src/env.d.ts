/// <reference types="astro/client" />

declare namespace App {
	interface Locals {
		/** Set by middleware on routes that need it (admin, account, auth pages, checkout). */
		user: import('./lib/auth').SessionUser | null;
	}
}
