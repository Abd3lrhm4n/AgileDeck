CREATE TABLE `Participant` (
	`id` text PRIMARY KEY NOT NULL,
	`displayName` text NOT NULL,
	`reconnectTokenHash` text,
	`joinedAt` integer NOT NULL,
	`lastSeenAt` integer,
	`leftAt` integer
);
--> statement-breakpoint
CREATE INDEX `Participant_joinedAt_idx` ON `Participant` (`joinedAt`);--> statement-breakpoint
CREATE INDEX `Participant_leftAt_idx` ON `Participant` (`leftAt`);--> statement-breakpoint
CREATE TABLE `Room` (
	`id` text PRIMARY KEY NOT NULL,
	`directoryCodeHash` text NOT NULL,
	`createdAt` integer NOT NULL,
	`status` text NOT NULL,
	`passwordSalt` text,
	`passwordHash` text,
	`passwordKdf` text,
	`deckValuesJson` text NOT NULL,
	`currentRoundId` text,
	`lastActivityAt` integer NOT NULL,
	`emptySinceAt` integer,
	`expiresAt` integer,
	FOREIGN KEY (`currentRoundId`) REFERENCES `Round`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "Room_singleton_check" CHECK("Room"."id" = 'room'),
	CONSTRAINT "Room_status_check" CHECK("Room"."status" IN ('active', 'expired'))
);
--> statement-breakpoint
CREATE TABLE `Round` (
	`id` text PRIMARY KEY NOT NULL,
	`roundNumber` integer NOT NULL,
	`title` text,
	`status` text NOT NULL,
	`startedAt` integer NOT NULL,
	`revealedAt` integer,
	CONSTRAINT "Round_status_check" CHECK("Round"."status" IN ('voting', 'revealed', 'cancelled'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `Round_roundNumber_unique` ON `Round` (`roundNumber`);--> statement-breakpoint
CREATE TABLE `RoundParticipant` (
	`roundId` text NOT NULL,
	`participantId` text NOT NULL,
	`addedAt` integer NOT NULL,
	PRIMARY KEY(`roundId`, `participantId`),
	FOREIGN KEY (`roundId`) REFERENCES `Round`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`participantId`) REFERENCES `Participant`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `RoundParticipant_roundId_idx` ON `RoundParticipant` (`roundId`);--> statement-breakpoint
CREATE TABLE `Vote` (
	`roundId` text NOT NULL,
	`participantId` text NOT NULL,
	`value` text NOT NULL,
	`submittedAt` integer NOT NULL,
	PRIMARY KEY(`roundId`, `participantId`),
	FOREIGN KEY (`roundId`) REFERENCES `Round`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`participantId`) REFERENCES `Participant`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `Vote_roundId_idx` ON `Vote` (`roundId`);