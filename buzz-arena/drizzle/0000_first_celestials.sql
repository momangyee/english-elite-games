CREATE TABLE `buzz_players` (
	`token_hash` text PRIMARY KEY NOT NULL,
	`code` text NOT NULL,
	`team` integer NOT NULL,
	FOREIGN KEY (`code`) REFERENCES `buzz_rooms`(`code`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `buzz_room_team` ON `buzz_players` (`code`,`team`);--> statement-breakpoint
CREATE TABLE `buzz_rooms` (
	`code` text PRIMARY KEY NOT NULL,
	`host_hash` text NOT NULL,
	`state` text NOT NULL,
	`revision` integer DEFAULT 0 NOT NULL,
	`expires_at` integer NOT NULL
);
