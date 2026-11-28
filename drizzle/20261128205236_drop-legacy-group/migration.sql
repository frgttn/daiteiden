-- Old Groups (1.1–6.2) mean nothing after DTEK moved to address-bound Groups (docs/adr/0003),
-- and 'told' changes shape from date → day to Group → date → day.
UPDATE `subscriber` SET `told` = '{}';--> statement-breakpoint
ALTER TABLE `subscriber` DROP COLUMN `grp`;
