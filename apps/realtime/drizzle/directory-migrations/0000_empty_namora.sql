CREATE TABLE `RoomRegistration` (
	`codeHash` text PRIMARY KEY NOT NULL,
	`roomObjectId` text NOT NULL,
	`status` text NOT NULL,
	`createdAt` integer NOT NULL,
	`reservationExpiresAt` integer,
	CONSTRAINT "RoomRegistration_status_check" CHECK("RoomRegistration"."status" IN ('reserved', 'active'))
);
--> statement-breakpoint
CREATE INDEX `RoomRegistration_status_reservationExpiresAt_idx` ON `RoomRegistration` (`status`,`reservationExpiresAt`);