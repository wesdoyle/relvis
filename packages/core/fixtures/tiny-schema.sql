CREATE SCHEMA app;
CREATE TYPE app.status AS ENUM ('active', 'disabled');
COMMENT ON TYPE app.status IS 'Account status';
CREATE TABLE app.users (
    id integer NOT NULL,
    email text NOT NULL,
    status app.status DEFAULT 'active'::app.status NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);
COMMENT ON TABLE app.users IS 'People who can log in';
COMMENT ON COLUMN app.users.email IS 'Unique login email';
CREATE SEQUENCE app.users_id_seq AS integer START WITH 1 INCREMENT BY 1 NO MINVALUE NO MAXVALUE CACHE 1;
ALTER SEQUENCE app.users_id_seq OWNED BY app.users.id;
ALTER TABLE ONLY app.users ALTER COLUMN id SET DEFAULT nextval('app.users_id_seq'::regclass);
CREATE TABLE app.teams (id integer NOT NULL, name text NOT NULL, owner_id integer NOT NULL, created_by integer);
CREATE TABLE app.memberships (user_id integer NOT NULL, team_id integer NOT NULL, joined_at timestamp with time zone DEFAULT now() NOT NULL);
CREATE TABLE app.projects (id integer NOT NULL, team_id integer NOT NULL, name text NOT NULL, parent_id integer, budget numeric(12,2));
CREATE TABLE app.tasks (id integer NOT NULL, project_id integer NOT NULL, assignee_id integer, title text NOT NULL, done boolean DEFAULT false NOT NULL);
CREATE TABLE app.profiles (user_id integer NOT NULL, bio text);
CREATE VIEW app.open_tasks AS SELECT t.id, t.title, p.name AS project FROM app.tasks t JOIN app.projects p ON p.id = t.project_id WHERE NOT t.done;
ALTER TABLE ONLY app.users ADD CONSTRAINT users_pkey PRIMARY KEY (id);
ALTER TABLE ONLY app.users ADD CONSTRAINT users_email_key UNIQUE (email);
ALTER TABLE ONLY app.teams ADD CONSTRAINT teams_pkey PRIMARY KEY (id);
ALTER TABLE ONLY app.memberships ADD CONSTRAINT memberships_pkey PRIMARY KEY (user_id, team_id);
ALTER TABLE ONLY app.projects ADD CONSTRAINT projects_pkey PRIMARY KEY (id);
ALTER TABLE ONLY app.tasks ADD CONSTRAINT tasks_pkey PRIMARY KEY (id);
ALTER TABLE ONLY app.profiles ADD CONSTRAINT profiles_pkey PRIMARY KEY (user_id);
ALTER TABLE ONLY app.teams ADD CONSTRAINT teams_owner_fk FOREIGN KEY (owner_id) REFERENCES app.users(id) ON DELETE RESTRICT;
ALTER TABLE ONLY app.teams ADD CONSTRAINT teams_created_by_fk FOREIGN KEY (created_by) REFERENCES app.users(id) ON DELETE SET NULL;
ALTER TABLE ONLY app.memberships ADD CONSTRAINT memberships_user_fk FOREIGN KEY (user_id) REFERENCES app.users(id) ON DELETE CASCADE;
ALTER TABLE ONLY app.memberships ADD CONSTRAINT memberships_team_fk FOREIGN KEY (team_id) REFERENCES app.teams(id) ON DELETE CASCADE;
ALTER TABLE ONLY app.projects ADD CONSTRAINT projects_team_fk FOREIGN KEY (team_id) REFERENCES app.teams(id);
ALTER TABLE ONLY app.projects ADD CONSTRAINT projects_parent_fk FOREIGN KEY (parent_id) REFERENCES app.projects(id);
ALTER TABLE ONLY app.tasks ADD CONSTRAINT tasks_project_fk FOREIGN KEY (project_id) REFERENCES app.projects(id) ON DELETE CASCADE;
ALTER TABLE ONLY app.tasks ADD CONSTRAINT tasks_assignee_fk FOREIGN KEY (assignee_id) REFERENCES app.users(id) ON DELETE SET NULL;
ALTER TABLE ONLY app.profiles ADD CONSTRAINT profiles_user_fk FOREIGN KEY (user_id) REFERENCES app.users(id) ON DELETE CASCADE;
CREATE INDEX tasks_project_idx ON app.tasks USING btree (project_id);
CREATE UNIQUE INDEX projects_team_name_idx ON app.projects USING btree (team_id, name) WHERE (parent_id IS NULL);
