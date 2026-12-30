# Right Doctor

Connects each patient to the right doctor. Doctors are approved by an admin and set their free timing; patients choose a department, say what help they need, and book a free slot.

| Folder | What it is | Runs on |
| --- | --- | --- |
| `frontend/` | Website (plain HTML, CSS, JavaScript; no build step) | S3 + CloudFront |
| `backend/` | Matching and booking API (Node.js, Express) | ECS Fargate behind a private load balancer |
| `lambda/assign-role/` | Puts a new user in the doctor or patient group | Lambda, called by Cognito |
| `lambda/send-email/` | Booking, cancellation and reminder emails | Lambda, called by EventBridge; sends with SES |
| `infra/` | All AWS resources, as code (CDK) | |

Profiles, timing and bookings are in DocumentDB. Certificates are in a private S3 bucket. Logs and alarms are in CloudWatch.

## Run on your computer

Needs Node.js 22. No AWS account or Docker.

```
cd backend
npm install
npm run dev
```

Open http://localhost:3000 (to use another port, set `PORT`). The first start downloads a local database. Sign-in has no password in this mode: type any email and pick a role. Emails are printed in the terminal.

To try the whole journey: sign in as a doctor, save the profile and upload a PDF; sign in as an admin and approve; sign in as the doctor and set timing; sign in as a patient and book.

Tests: `npm test` in `backend/`, and `npm install`, then `npm test` in `infra/`.

## Deploy to AWS

**This costs money for as long as it exists, even with no users.** In Mumbai (`ap-south-1`) it is roughly **US$154 a month** before tax, at December 2026 prices: DocumentDB 82, NAT gateway 41, load balancer 17, Fargate 9, public IP address 4. Storage and traffic are extra. Check the [AWS Pricing Calculator](https://calculator.aws) for your region, set a budget alert first, and delete the stack when you are not using it (see below).

The simplest way is AWS CloudShell, which already has the AWS CLI, Node.js and Docker, and is already signed in.

1. Make a zip of this project **without** the `node_modules`, `.local` and `cdk.out` folders.
2. In the AWS console choose your region, open CloudShell, and upload the zip with Actions > Upload file.
3. Run this with your own zip name and email addresses:

   ```
   mkdir -p /tmp/app && unzip -q ~/doctor-appointment-app.zip -d /tmp/app
   cd /tmp/app            # then cd into the folder that contains "infra", if there is one
   cd infra && npm ci
   npx cdk bootstrap -c senderEmail=you@example.com -c alertEmail=you@example.com
   npx cdk deploy -c senderEmail=you@example.com -c alertEmail=you@example.com
   ```

   `senderEmail` is the address that emails come from. If it is already listed under Identities in SES in this region, delete it there first, or the deployment fails. `alertEmail` receives the alarms. Use the same values each time you deploy.
4. AWS sends confirmation emails to those addresses (SES for the sender, SNS for alerts). Click both links.
5. The command prints `WebsiteUrl` and `UserPoolId`. Open the website and create an account.

### Make yourself the admin

Nobody can sign up as an admin. Create an account on the website, confirm the email, then run:

```
aws cognito-idp admin-add-user-to-group --user-pool-id <UserPoolId> --username you@example.com --group-name admin
```

Sign out and in again.

### Emails to real patients

New AWS accounts are in the SES sandbox, where emails reach **only verified addresses**. Bookings still work, but the email fails and raises an alarm. Verify your test addresses in SES, or request production access in the SES console.

### Delete it

```
npx cdk destroy -c senderEmail=you@example.com -c alertEmail=you@example.com
```

To protect patient data, this keeps the certificate bucket, the Cognito user pool and a final database snapshot. Delete those yourself in the console if you no longer need them; the bucket and snapshot have a small storage cost. The `CDKToolkit` stack made by `cdk bootstrap` also stays.

If deletion stops at the VPC, wait a while, delete the security group named `CloudFront-VPCOrigins-Service-SG` in that VPC if it is still there, and run the command again. Check in the CloudFormation console that the stack is really gone, because anything left keeps costing money.

## Good to know

- **Double booking** is prevented by a unique index in the database, not by a check in the code.
- **Approval:** changing the name, department, specialization, qualification, experience or certificate sends the doctor back to the admin.
- **Removing a doctor or patient:** use Turn off on the admin's Users page. It works at once; changing their Cognito group does not.
- **Leave** blocks new bookings. Existing bookings stay until the doctor cancels them.
- **Reminders** go out 24 hours before, or 1 hour before for late bookings.
- **Time zone** is India (`Asia/Kolkata`). Change it with `timeZone` in `infra/cdk.json`.
- **Before real patients use it:** health data has legal requirements (in India, the DPDP Act). Get advice on consent and retention. Also consider a second database instance, NAT gateway and API task, so that one failure does not stop the app.
