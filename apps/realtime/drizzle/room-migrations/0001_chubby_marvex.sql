CREATE TABLE `CompletedCommand` (
	`sequence` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`participantId` text NOT NULL,
	`requestId` text NOT NULL,
	FOREIGN KEY (`participantId`) REFERENCES `Participant`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `CompletedCommand_participant_request_unique` ON `CompletedCommand` (`participantId`,`requestId`);